/**
 * Every TypeScript example of the skills that show how apps use pumice.js
 * (api-framework-stack, api-route-structure, api-route-procedures), compiled.
 *
 * Each `it` holds one example, copied as the skill writes it, inside a
 * function that is never called: the compiler checks it, Vitest only sees a
 * function. The skills' modules are laid out here as the app has them:
 * `src/server.ts`, `src/lib/server-plugins/auth.ts` and
 * `src/lib/procedures.ts` are the examples themselves, the rest (`prisma`,
 * the repos, the schemas) are declared.
 */
/* eslint-disable @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any -- examples are copied as the skills write them */
import { describe, expect, it } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  AuthenticationPlugin,
  ClientGenerationPlugin,
  CorsPlugin,
  DocsPlugin,
  RatelimitPlugin,
  ServerBuilder,
  z,
  type ServerPlugin,
} from "pumice.js";

// ─── What the examples assume of the app ───────────────────────────────────

type User = { id: number; name: string; email: string };
type Session = {
  id: number;
  token: string;
  userId: number;
  expiresAt: Date;
};
type Board = { id: number; name: string; userId: number; isPublic: boolean };
type Post = { id: number; title: string; userId: number };
type Invite = { id: number; userId: number };

declare const prisma: {
  session: {
    findUnique(query: {
      where: { token: string; expiresAt: { gt: Date } };
    }): Promise<Session | null>;
  };
  user: {
    findUnique(query: { where: { id: number } }): Promise<User | null>;
  };
};

// @/lib/repos
declare const boardRepo: {
  find(query: {
    where: { name: string; userId: number };
  }): Promise<Board | null>;
  fetch(query: { where: { id: number } }): Promise<Board | null>;
  create(input: { name: string; userId: number }): Promise<Board>;
  update(query: {
    where: { id: number };
    data: Partial<Pick<Board, "name" | "isPublic">>;
  }): Promise<Board>;
  delete(id: number): Promise<void>;
};
declare const postRepo: {
  fetch(query: { where: { id: number } }): Promise<Post | null>;
  findMany(query: {
    where: { userId: number; title: { contains: string } };
  }): Promise<Post[]>;
};
declare const inviteRepo: {
  find(query: { where: { id: number } }): Promise<Invite | null>;
};

// @/lib/schemas
const BoardSchema = z.object({
  id: z.number(),
  name: z.string(),
  userId: z.number(),
  isPublic: z.boolean(),
});
const PostSchema = z.object({
  id: z.number(),
  title: z.string(),
  userId: z.number(),
});

// @/lib/helpers/zod-utils: a `.partial()` body for PATCH-style edits.
const zEditBody = <TShape extends z.ZodRawShape>(shape: TShape) =>
  z.object(shape).partial();

// ./lib/server-plugins/client-ip and ./lib/server-plugins/docs
declare function ClientIpPlugin(): ServerPlugin<{ clientIp?: string }>;
declare const docsPlugin: ReturnType<typeof DocsPlugin>;

// ./lib/workers
declare function startWorkers(): void;

// ─── src/lib/server-plugins/auth.ts (api-framework-stack › Auth is a plugin) ─

export const authPlugin = AuthenticationPlugin({
  authenticator: async (c) => {
    const token = c.req.header("Authorization");
    if (!token) return { authenticated: false };

    const session = await prisma.session.findUnique({
      where: { token, expiresAt: { gt: new Date() } },
    });
    if (!session) return { authenticated: false };

    const user = await prisma.user.findUnique({
      where: { id: session.userId },
    });
    if (!user) return { authenticated: false };

    return { authenticated: true, data: { user, session } };
  },
});

// Lets route/procedure code refer to the resolved auth shape by name
// instead of re-deriving it from the plugin generic every time it's needed.
type ExtractAuthState<T> =
  T extends ServerPlugin<infer P extends { auth: any }, any, any>
    ? P["auth"]
    : never;

export type AuthState = ExtractAuthState<typeof authPlugin>;

// ─── src/server.ts (api-framework-stack › Server composition) ──────────────

/** Never called: the route, procedure and middleware examples use its type. */
const buildServer = () =>
  new ServerBuilder()
    // Keeps route discovery aligned with the current runtime tree
    // (`src` in dev, `dist/src` after build).
    .rootDir(__dirname)
    .use(new CorsPlugin())
    .use(ClientIpPlugin())
    // The manifest lists every route and its config; gate it so only codegen
    // (local runs, CI) can read it in production.
    .use(
      ClientGenerationPlugin({
        authenticator: (c) => {
          // An unset token must lock the manifest, not open it.
          const token = process.env.CODEGEN_TOKEN;
          return token && c.req.header("x-codegen-token") === token
            ? { allow: true }
            : { allow: false, status: 404 };
        },
      }),
    )
    .use(docsPlugin)
    .use(authPlugin)
    .use(RatelimitPlugin())
    .config({
      routes: {
        authentication: {
          required: true,
        },
        ratelimit: {
          limit: 120,
          timeframe: 1000 * 60, // 1 minute
        },
      },
    })
    .build();

declare const server: ReturnType<typeof buildServer>;

// @/lib/contexts/request: the per-request async context `context.mw.ts` enters.
declare const requestContext: AsyncLocalStorage<{
  headers: Record<string, string>;
  auth: AuthState;
}>;

// ─── src/lib/procedures.ts (api-route-procedures › The shape) ──────────────

const OWNER_SCOPED_METHODS = ["get", "post", "patch", "delete"] as const;
type OwnerScopedMethod = (typeof OWNER_SCOPED_METHODS)[number];

/** Shared per-route config shape for any "owned resource" procedure. */
export type OwnerScopedConfig = {
  /**
   * When true, the resource owner may differ from the authenticated user
   * (auth is still required). Use for resources meant to be visible across
   * owners — e.g. viewing another user's public post.
   */
  allowAnyUser?: boolean;
  /**
   * When `allowAnyUser` is not set, the resource owner must match the
   * session user unless the request uses one of these methods — e.g.
   * `["get"]` to allow cross-owner reads while keeping writes owner-only.
   */
  relaxMatchingUserForMethods?: OwnerScopedMethod[];
};

function methodOf(method: string | undefined): OwnerScopedMethod | undefined {
  const m = (method ?? "get").toLowerCase();
  return (OWNER_SCOPED_METHODS as readonly string[]).includes(m)
    ? (m as OwnerScopedMethod)
    : undefined;
}

/**
 * The procedures of `src/lib/procedures.ts`. Never called: the route
 * examples call it inside their own never-called function, as they import
 * the module.
 */
const defineProcedures = () => {
  /**
   * Requires a post to exist and, unless relaxed, the session user to own it.
   *
   * @example
   * server.route().procedure(postProcedure()).get().handle((c) => c.procedures.post);
   */
  const postProcedure = server
    .procedure()
    .config<OwnerScopedConfig>()
    .params(z.object({ postId: z.number() }))
    .handle(async (c) => {
      const post = await postRepo.fetch({ where: { id: c.params.postId } });
      if (!post) throw 404;

      if (c.config.allowAnyUser === true) return { post };

      const method = methodOf(c.req.method);
      const relaxed =
        method !== undefined &&
        c.config.relaxMatchingUserForMethods?.includes(method) === true;

      if (!relaxed && post.userId !== c.auth.data?.user.id) throw 403;

      return { post };
    });

  // A second, independent procedure for a different resource.
  const boardProcedure = server
    .procedure()
    .config<OwnerScopedConfig>()
    .params(z.object({ boardId: z.number() }))
    .handle(async (c) => {
      const board = await boardRepo.fetch({ where: { id: c.params.boardId } });
      if (!board) throw 404;
      if (c.config.allowAnyUser === true) return { board };

      const method = methodOf(c.req.method);
      const relaxed =
        method !== undefined &&
        c.config.relaxMatchingUserForMethods?.includes(method) === true;
      if (!relaxed && board.userId !== c.auth.data?.user.id) throw 403;

      return { board };
    });

  // A procedure that doesn't need per-call-site variation.
  const inviteProcedure = server
    .procedure()
    .params(z.object({ inviteId: z.number() }))
    .handle(async (c) => {
      const invite = await inviteRepo.find({
        where: { id: c.params.inviteId },
      });
      if (!invite) throw 404;
      if (invite.userId !== c.auth.data.user.id) throw 403;
      return { invite };
    });

  return { postProcedure, boardProcedure, inviteProcedure };
};

// ─── skills/api-framework-stack.md ─────────────────────────────────────────

describe("skills/api-framework-stack.md", () => {
  it("api-framework-stack: Server composition", () => {
    const compiles = () => {
      // The example is `buildServer` above, as `src/server.ts` exports it.
      const server = buildServer();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-framework-stack: Auth is a plugin, not per-route middleware", () => {
    const compiles = () => {
      // The example is `authPlugin` and `AuthState` above, as
      // `src/lib/server-plugins/auth.ts` exports them.
      const auth: AuthState = { authenticated: false };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-framework-stack: Process entrypoint", () => {
    const compiles = () => {
      // import "dotenv/config";
      // import "./schedules/expire-stale-sessions";
      // import "./schedules/daily-usage-reset";

      startWorkers();

      // No top-level await: the app is CommonJS (it uses `__dirname` above).
      server.listen({ port: 3000 }).catch((error) => {
        console.error(error);
        process.exit(1);
      });

      process.on("uncaughtException", (error) => {
        console.error(error);
      });

      process.on("unhandledRejection", (error) => {
        console.error(error);
      });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── skills/api-route-structure.md ─────────────────────────────────────────

describe("skills/api-route-structure.md", () => {
  it("api-route-structure: Index-style route file › collection-level (POST /boards)", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .describe("Create a new board")
        .body(z.object({ name: z.string().min(3) }).strict())
        .response(BoardSchema)
        .throws({
          409: { message: "A board with this name already exists" },
        })
        .handle(async (c) => {
          const { name } = c.body;

          const existing = await boardRepo.find({
            where: { name, userId: c.auth.data.user.id },
          });
          if (existing) {
            throw c.error({ status: 409 });
          }

          const board = await boardRepo.create({
            name,
            userId: c.auth.data.user.id,
          });
          return c.response({ status: 201, data: board });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-structure: Index-style route file › item-level (/boards/:boardId)", () => {
    const compiles = () => {
      const { boardProcedure } = defineProcedures();

      server
        .route()
        .procedure(boardProcedure())

        .get()
        .describe("Get a single board by ID")
        .response(BoardSchema)
        .handle((c) => c.procedures.board)

        .patch()
        .describe("Rename or reconfigure a board")
        .body(zEditBody({ name: z.string().min(3), isPublic: z.boolean() }))
        .response(BoardSchema)
        .handle(async (c) => {
          return boardRepo.update({
            where: { id: c.params.boardId },
            data: c.body,
          });
        })

        .delete()
        .describe("Delete a board")
        .response(z.void())
        .handle(async (c) => {
          await boardRepo.delete(c.procedures.board.id);
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-structure: Named action file (GET /posts/search)", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .describe("Search the current user's posts by title")
        .query(z.object({ q: z.string().min(1) }))
        .response(z.array(PostSchema))
        .handle(async (c) => {
          return postRepo.findMany({
            where: {
              userId: c.auth.data.user.id,
              title: { contains: c.query.q },
            },
          });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-structure: Scoped middleware (context.mw.ts)", () => {
    const compiles = () => {
      server
        .middleware()
        .describe("Enter the per-request async context")
        .handle(async (c, next) => {
          return requestContext.run(
            { headers: c.req.header(), auth: c.auth },
            () => next(),
          );
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-structure: Per-route config overrides", () => {
    const compiles = () => {
      // Public health check — no auth required.
      server
        .route()
        .get()
        .config({ authentication: { required: false } })
        .describe("Health check")
        .response(z.string())
        .handle(() => "ok");

      // An upload endpoint that does its own throughput control downstream,
      // so the blanket per-minute limit doesn't apply here.
      server
        .route()
        .post()
        .describe("Upload a post attachment")
        .config({ ratelimit: { limit: 999999, timeframe: 1000 } })
        .file({
          allowedTypes: ["image/png", "image/jpeg", "image/webp"],
          maxSize: 1024 * 1024 * 16,
        })
        .handle(async (c) => {
          /* c.file is the validated upload */
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-structure: The handler chain, read as a spec", () => {
    const compiles = () => {
      // What the `// ...` of the example stand for.
      const importFailed: boolean = false;
      const board: Board = {
        id: 1,
        name: "Imported",
        userId: 1,
        isPublic: false,
      };

      server
        .route()
        .post()
        .describe("Import a board from an external service")
        .body(z.object({ sourceUrl: z.string().url() }))
        .response(BoardSchema)
        .throws({
          409: { message: "A board with this name already exists" },
          422: {
            message: "The external service rejected the import",
            data: z.object({ reason: z.string() }),
          },
        })
        .handle(async (c) => {
          // ...
          if (importFailed) {
            throw c.error({ status: 422, data: { reason: "rate_limited" } });
          }
          return board;
        });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── skills/api-route-procedures.md ────────────────────────────────────────

describe("skills/api-route-procedures.md", () => {
  it("api-route-procedures: The shape (postProcedure)", () => {
    const compiles = () => {
      // The example is `postProcedure` in `defineProcedures` above, as
      // `src/lib/procedures.ts` exports it.
      const { postProcedure } = defineProcedures();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-procedures: The shape › used from a route", () => {
    const compiles = () => {
      const { postProcedure } = defineProcedures();

      server
        .route()
        .procedure(postProcedure({ relaxMatchingUserForMethods: ["get"] }))

        .get()
        .describe("Get a post (any owner)")
        .handle((c) => c.procedures.post)

        .patch()
        .describe("Edit a post (owner only)")
        .body(z.object({ title: z.string() }))
        .handle(async (c) => {
          // c.procedures.post is guaranteed to exist and (for this method) be
          // owned by the caller — no defensive `if (!post)` needed here.
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-procedures: The shape › a second procedure (boardProcedure)", () => {
    const compiles = () => {
      const { boardProcedure } = defineProcedures();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("api-route-procedures: The shape › without .config<...>() (inviteProcedure)", () => {
    const compiles = () => {
      const { inviteProcedure } = defineProcedures();
    };
    expect(compiles).toBeTypeOf("function");
  });
});
