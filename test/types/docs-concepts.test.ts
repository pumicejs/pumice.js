/**
 * Every TypeScript example of docs/getting-started.md and docs/concepts/*.md,
 * compiled.
 *
 * Each `it` holds one example, copied as the page writes it, inside a function
 * that is never called: the compiler checks it, Vitest only sees a function.
 * What an example leaves implicit (the shared `server`, imports, the app's
 * `db`, repos and helpers, the start of a chain that a fragment continues) is
 * declared here. A line the page marks as a compile error carries a
 * `@ts-expect-error`, so the claim is checked too.
 */
/* eslint-disable @typescript-eslint/no-unused-vars, @typescript-eslint/no-unused-expressions -- examples are copied as the docs write them */
import { describe, expect, expectTypeOf, it } from "vitest";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, MiddlewareHandler } from "hono";
import {
  AuthenticationPlugin,
  buildApiJsonSuccessBody,
  ClientGenerationPlugin,
  CorsPlugin,
  createApiJsonErrorResponse,
  createApiJsonSuccessResponse,
  DocsPlugin,
  IdempotencyPlugin,
  LoggerPlugin,
  RatelimitPlugin,
  RequestIdPlugin,
  Server,
  ServerBuilder,
  z,
  type ApiJsonErrorBody,
  type ApiJsonSuccessBody,
  type AuthState,
  type Authenticator,
  type ContextRefinementRule,
  type ModelDefinition,
  type RatelimitingHelpers,
  type RouteAroundHook,
  type RouteBeforeValidationHook,
  type ServerPlugin,
} from "pumice.js";

// ─── What the examples assume of the app ───────────────────────────────────

type User = {
  id: number;
  name: string;
  email: string;
  role: "user" | "admin";
  isStaff: boolean;
  tier: "none" | "free" | "expired" | "pro";
};
type Post = { id: number; title: string; ownerId: number; authorId: number };

declare const db: {
  users: {
    find(id: number): Promise<User | undefined>;
    findByEmail(email: string): Promise<User | undefined>;
    create(input: { name: string; email: string }): Promise<User>;
    update(id: number, updates: Record<string, unknown>): Promise<User>;
    delete(id: number): Promise<void>;
  };
  items: {
    find(id: string): Promise<{ id: string; archived: boolean } | undefined>;
  };
  posts: { find(id: string): Promise<Post | undefined> };
  uploads: {
    create(input: { title: string; blob: ArrayBuffer }): Promise<{
      id: string;
    }>;
  };
  transaction<T>(work: () => Promise<T>): Promise<T>;
  UniqueConstraintError: new (message?: string) => Error;
};
declare const repos: {
  users: {
    findUnique(query: { where: { id: number } }): Promise<User | null>;
  };
  posts: {
    findUnique(query: { where: { id: number } }): Promise<Post | null>;
  };
  memberships: {
    find(query: {
      orgId: number;
      userId: number;
    }): Promise<{ role: "owner" | "member" } | undefined>;
  };
  orgs: { find(id: number): Promise<{ id: number; name: string } | undefined> };
};
declare const storage: {
  put(name: string, data: Buffer | ArrayBuffer): Promise<string>;
  putImage(data: Buffer): Promise<{ url: string }>;
  putDocument(name: string, data: ArrayBuffer): Promise<string>;
};
declare const audit: { log(event: string, detail: unknown): Promise<void> };
declare const featureFlags: {
  isEnabled(flag: string, userId: number): Promise<boolean>;
};
declare const cache: { get(path: string): Response | undefined };
declare const authenticator: Authenticator<{ user: User }>;
declare const adminGuardMiddleware: MiddlewareHandler;
declare function doIt(input?: unknown): Promise<{ done: true }>;
declare function doWork(): Promise<{ done: true }>;
declare function renamePost(post: Post, changes: { title: string }): Post;
declare function getImageMeta(
  data: Buffer,
): Promise<{ width: number; height: number }>;
/** A guard the app writes against Hono's context, as Hono's helpers are. */
declare function isStaff(c: Context): boolean;
declare function findExport(id: string): Promise<
  | {
      url: string;
      run(signal: AbortSignal): AsyncIterable<number>;
    }
  | undefined
>;
declare function watchOrders(
  id: string,
  signal: AbortSignal,
): AsyncIterable<{ event: "order"; data: { id: string } }>;
declare function openFeed(): Promise<{
  items(signal: AbortSignal): AsyncIterable<{ id: string }>;
  close(): Promise<void>;
}>;
declare function getUser(): Promise<User>;
declare const heavy: boolean;
declare const freshlyCreated: boolean;

const UserSchema = z.object({ id: z.number(), name: z.string() });
const NewUserSchema = UserSchema.extend({ invitedAt: z.string() });
const UpdateUserSchema = UserSchema.partial();
const EditSchema = z.object({ title: z.string() });
declare function updateUser(
  user: User,
  changes: z.infer<typeof UpdateUserSchema>,
): Promise<User>;
declare function deleteUser(user: User): Promise<void>;
declare function updatePost(
  post: Post,
  edit: z.infer<typeof EditSchema>,
): Promise<Post>;

/** The server the route, procedure and middleware examples register on. */
const server = new ServerBuilder()
  .use(
    AuthenticationPlugin<"auth", { user: User }>({
      authenticator: () => ({ authenticated: false }),
    }),
  )
  .use(RatelimitPlugin())
  .use(IdempotencyPlugin())
  .use(ClientGenerationPlugin())
  .use(DocsPlugin({ tags: [{ name: "internal" }] }))
  .use(RequestIdPlugin())
  .config({ routes: { authentication: { required: true } } })
  .build();

/**
 * docs/concepts/procedures.md › Definition (`src/procedures/user.ts`). Never
 * called: the examples that attach `userProcedure` call it inside their own
 * never-called function, as a route file imports it.
 */
const defineUserProcedure = () =>
  server
    .procedure()
    // Type-only: declares the config shape the use site must pass.
    .config<{ skipOwnershipCheck?: boolean }>()
    // Optional params merged into the route's params; route wins on key collision.
    .params(z.object({ userId: z.coerce.number().int().positive() }))
    // Optional errors this procedure throws; added to the route's contract.
    .throws({
      404: { message: "User not found." },
      403: { NOT_YOURS: { message: "This isn't your account." } },
    })
    // Handler — runs once per request, after validation.
    .handle(async (c) => {
      const user = await repos.users.findUnique({
        where: { id: c.params.userId },
      });
      if (!user) throw c.error({ status: 404 });

      if (!c.config.skipOwnershipCheck && user.id !== c.auth.data.user.id) {
        throw c.error({ status: 403, code: "NOT_YOURS" });
      }

      return { user };
    });

// ─── docs/getting-started.md ───────────────────────────────────────────────

describe("docs/getting-started.md", () => {
  it("getting-started: 2. Create a shared server", () => {
    const compiles = () => {
      const server = new ServerBuilder()
        .basePath("routes") // optional — default is "routes"
        .use(new LoggerPlugin())
        .use(new CorsPlugin({ origin: "*" }))
        .config({
          routes: {
            // server-wide route defaults; deep-merged with per-route .config(...)
          },
        })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("getting-started: 3. Boot the server", () => {
    const compiles = async () => {
      await server.listen({ port: 3000 });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("getting-started: 4. Write a route", () => {
    const compiles = () => {
      const UserSchema = z.object({
        id: z.number().int().positive(),
        name: z.string(),
        email: z.email(),
      });

      server
        .route()
        .params(z.object({ id: z.coerce.number().int().positive() }))
        .get()
        .describe("Fetch a user by id")
        .response(UserSchema)
        .throws({ 404: z.void() })
        .handle(async (c) => {
          const user = await db.users.find(c.params.id);
          if (!user) throw 404;
          return user; // typed by UserSchema (not checked at runtime), wrapped in the success envelope
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("getting-started: 5. Add a second method on the same path", () => {
    const compiles = () => {
      const UserSchema = z.object({
        id: z.number().int().positive(),
        name: z.string(),
        email: z.email(),
      });

      server
        .route()
        .params(z.object({ id: z.coerce.number().int().positive() }))
        .get()
        .describe("Fetch a user by id")
        .response(UserSchema)
        .throws({ 404: z.void() })
        .handle(async (c) => {
          const user = await db.users.find(c.params.id);
          if (!user) throw 404;
          return user;
        })
        .delete()
        .describe("Delete a user by id")
        .response(z.void())
        .handle(async (c) => {
          await db.users.delete(c.params.id);
          return c.response({ status: 204, data: undefined });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("getting-started: 6. (Optional) Run the docs and codegen endpoints", () => {
    const compiles = () => {
      const server = new ServerBuilder()
        .use(ClientGenerationPlugin()) // GET /@client
        .use(
          DocsPlugin({
            tags: [{ name: "users", label: "Users", color: "#7c3aed" }],
            groups: [{ name: "Users", match: { pathPrefix: "/users" } }],
          }),
        ) // GET /@docs
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/error-handling.md ───────────────────────────────────────

describe("docs/concepts/error-handling.md", () => {
  it("error-handling: The three forms › 1. Schema form", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({ 404: z.void() })
        .handle(() => "ok");
      server
        .route()
        .get()
        .throws({ 422: z.object({ field: z.string(), reason: z.string() }) })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: The three forms › 2. Descriptor form", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({
          409: {
            message: "Resource is in a conflicting state.",
            data: z.object({ existingId: z.number() }),
            issues: z.array(z.object({ path: z.array(z.string()) })).optional(),
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: The three forms › 3. Code-map form", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({
          401: {
            INVALID_CREDENTIALS: { message: "Wrong email or password." },
            EXPIRED: { message: "Session expired." },
            LOCKED: {
              message: "Account is locked.",
              data: z.object({ unlocksAt: z.iso.datetime() }),
            },
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: How c.error(...) is typed", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({
          404: z.void(),
          409: {
            message: "Conflict.",
            data: z.object({ existingId: z.number() }),
          },
          401: { INVALID_CREDENTIALS: { message: "Bad credentials." } },
        })
        .handle((c) => {
          throw c.error({ status: 404 }); // OK
          throw c.error({ status: 409, data: { existingId: 7 } }); // OK
          throw c.error({ status: 401, code: "INVALID_CREDENTIALS" }); // OK
          // @ts-expect-error the page: compile error
          throw c.error({ status: 401, code: "FOO" }); // compile error
          // @ts-expect-error the page: compile error
          throw c.error({ status: 418 }); // compile error
          // @ts-expect-error the page: compile error (data missing)
          throw c.error({ status: 409 }); // compile error (data missing)
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Shorthand throw <status>", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.string() }))
        .get()
        .throws({ 404: z.void(), 410: z.void() })
        .handle(async (c) => {
          const item = await db.items.find(c.params.id);
          if (!item) throw 404;
          if (item.archived) throw 410;
          return item;
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Throwing from procedures", () => {
    const compiles = () => {
      const postProcedure = server
        .procedure()
        .params(z.object({ postId: z.string() }))
        .throws({
          404: z.void(),
          403: { NOT_OWNER: { message: "This isn't your post." } },
        })
        .handle(async (c) => {
          const post = await db.posts.find(c.params.postId);
          if (!post) throw c.error({ status: 404 });
          if (post.ownerId !== c.auth.data.user.id) {
            throw c.error({ status: 403, code: "NOT_OWNER" });
          }
          return { post };
        });

      server
        .route()
        .procedure(postProcedure()) // 404, 403 NOT_OWNER
        .patch()
        .body(z.object({ title: z.string() }))
        .throws({ 409: { TITLE_TAKEN: { message: "Title taken." } } }) // and 409 TITLE_TAKEN
        .handle((c) => renamePost(c.procedures.post, c.body));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Throwing from middleware", () => {
    const compiles = () => {
      server
        .middleware()
        .throws({ 403: { STAFF_ONLY: { message: "Staff only." } } })
        .handle(async (c, next) => {
          if (!c.auth.data?.user.isStaff) {
            throw c.error({ status: 403, code: "STAFF_ONLY" });
          }
          return next();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Patterns › Re-throw to escalate", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .handle(async () => {
          try {
            await doIt();
          } catch (e) {
            await audit.log("attempt", e);
            throw e; // preserves the typed error envelope
          }
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Patterns › Map an underlying error to a typed error", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .throws({ 409: { CONFLICT: { message: "Database state conflict." } } })
        .handle(async (c) => {
          try {
            return await db.transaction(async () => doWork());
          } catch (e) {
            if (e instanceof db.UniqueConstraintError) {
              throw c.error({ status: 409, code: "CONFLICT" });
            }
            throw e; // unexpected: logged, answered with a generic 500
          }
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Patterns › Validation-style errors with issues", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .body(z.object({ email: z.string(), password: z.string() }))
        .throws({
          422: {
            message: "Invalid input.",
            issues: z.array(
              z.object({
                field: z.string(),
                reason: z.string(),
              }),
            ),
          },
        })
        .handle((c) => {
          const issues: Array<{ field: string; reason: string }> = [];
          if (!c.body.email.includes("@"))
            issues.push({ field: "email", reason: "Invalid email" });
          if (c.body.password.length < 8)
            issues.push({ field: "password", reason: "Too short" });
          if (issues.length > 0) {
            throw c.error({ status: 422, issues });
          }
          return doIt(c.body);
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("error-handling: Patterns › Code-maps for tiered failures", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({
          402: {
            PAYMENT_REQUIRED: { message: "Subscription required." },
            PLAN_NOT_INCLUDED: {
              message: "Your plan doesn't include this feature.",
            },
            TRIAL_EXPIRED: { message: "Trial period ended." },
          },
        })
        .handle(async (c) => {
          const tier = c.auth.data.user.tier;
          if (tier === "none")
            throw c.error({ status: 402, code: "PAYMENT_REQUIRED" });
          if (tier === "free")
            throw c.error({ status: 402, code: "PLAN_NOT_INCLUDED" });
          if (tier === "expired")
            throw c.error({ status: 402, code: "TRIAL_EXPIRED" });
          return doIt();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/file-uploads.md ─────────────────────────────────────────

describe("docs/concepts/file-uploads.md", () => {
  it("file-uploads: Single-file uploads — .file(config)", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .describe("Upload an avatar")
        .file({
          fieldName: "avatar",
          maxSize: 2 * 1024 * 1024, // 2 MiB
          allowedTypes: ["image/png", "image/jpeg", ".webp"],
          required: true, // default
        })
        .response(z.object({ url: z.string() }))
        .handle(async (c) => {
          const buf = Buffer.from(await c.file.arrayBuffer());
          const url = await storage.put(c.file.name, buf);
          return { url };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Single-file uploads › c.file is a File", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .file({ fieldName: "avatar" })
        .handle(async (c) => {
          c.file.name; // original filename (string)
          c.file.type; // MIME type (string)
          c.file.size; // bytes (number)
          await c.file.arrayBuffer();
          await c.file.text();
          c.file.stream(); // ReadableStream<Uint8Array>
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Multi-file uploads — .files(config)", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .files({
          fieldName: "attachments",
          maxCount: 5,
          maxSize: 5 * 1024 * 1024, // each file ≤ 5 MiB
          totalMaxSize: 20 * 1024 * 1024, // all combined ≤ 20 MiB
          allowedTypes: ["application/pdf", "image/*"],
        })
        .handle(async (c) => {
          // c.files: File[]
          const names = c.files.map((f) => f.name);
          return { names };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Type matching", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .file({ allowedTypes: ["image/png", "image/jpeg"] }) // strict
        .handle(() => "ok");
      server
        .route()
        .post()
        .file({ allowedTypes: ["image/*"] }) // any image
        .handle(() => "ok");
      server
        .route()
        .post()
        .file({ allowedTypes: ["image/*", ".gif"] }) // any image + GIF by extension
        .handle(() => "ok");
      server
        .route()
        .post()
        .file({ allowedTypes: ["application/pdf", "text/plain"] }) // docs only
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Combining files with body / query / headers", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .body(z.object({ title: z.string() })) // additional form fields parsed as the body
        .file({ fieldName: "thumbnail" })
        .handle(async (c) => {
          const file = c.file;
          const title = c.body.title; // typed: string
          return await db.uploads.create({
            title,
            blob: await file.arrayBuffer(),
          });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Common patterns › Image-only upload with size + dimensions check", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .file({
          fieldName: "image",
          allowedTypes: ["image/png", "image/jpeg", "image/webp"],
          maxSize: 5 * 1024 * 1024,
        })
        .handle(async (c) => {
          const buf = Buffer.from(await c.file.arrayBuffer());
          const meta = await getImageMeta(buf);
          if (meta.width > 4096 || meta.height > 4096) {
            throw c.error({
              status: 413,
              code: "TOO_LARGE",
              message: "Image too large.",
            });
          }
          return await storage.putImage(buf);
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Common patterns › Optional file field", () => {
    const compiles = () => {
      server
        .route()
        .patch()
        .body(z.object({ name: z.string().optional() }))
        .file({ fieldName: "avatar", required: false })
        .handle(async (c) => {
          const updates: Record<string, unknown> = {};
          if (c.body.name) updates.name = c.body.name;
          if (c.file)
            updates.avatar = await storage.put(
              c.file.name,
              await c.file.arrayBuffer(),
            );
          return await db.users.update(c.auth.data.user.id, updates);
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Common patterns › Bulk file upload with mixed types", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .files({
          fieldName: "documents",
          allowedTypes: ["application/pdf", "image/*", ".docx", ".xlsx"],
          maxCount: 10,
          totalMaxSize: 25 * 1024 * 1024,
        })
        .handle(async (c) => {
          const ids = await Promise.all(
            c.files.map(async (f) =>
              storage.putDocument(f.name, await f.arrayBuffer()),
            ),
          );
          return { uploaded: ids };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("file-uploads: Common patterns › One of .file(...) and .files(...) per route", () => {
    const compiles = () => {
      // A refused `.file()` / `.files()` is reported from the chain's start.
      // @ts-expect-error keep .file(...) or .files(...)
      server
        .route()
        .post()
        .file({ fieldName: "thumbnail" })
        .files({ fieldName: "attachments", maxCount: 5 }); // ✗ keep .file(...) or .files(...)
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/middleware.md ───────────────────────────────────────────

describe("docs/concepts/middleware.md", () => {
  it("middleware: Declaring middleware", () => {
    const compiles = () => {
      server
        .middleware()
        .describe("Staff-only guard")
        .throws({ 403: { STAFF_ONLY: { message: "Staff access required." } } })
        .handle(async (c, next) => {
          if (c.auth.data?.user.role !== "admin") {
            throw c.error({ status: 403, code: "STAFF_ONLY" });
          }
          return next();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("middleware: Throwing, returning a Response, or await next() › Guard", () => {
    const compiles = () => {
      server
        .middleware()
        .throws({ 403: { STAFF_ONLY: { message: "Staff access required." } } })
        .handle(async (c, next) => {
          if (!isStaff(c)) {
            throw c.error({ status: 403, code: "STAFF_ONLY" });
          }
          return next();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("middleware: Throwing, returning a Response, or await next() › Short-circuit", () => {
    const compiles = () => {
      server
        .middleware()
        .handle(async (c, next) => cache.get(c.req.path) ?? next());
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("middleware: Throwing, returning a Response, or await next() › Wrap", () => {
    const compiles = () => {
      server.middleware().handle(async (c, next) => {
        const start = Date.now();
        const response = await next();
        console.log(
          `${c.req.method} ${c.req.path} took ${Date.now() - start}ms`,
        );
        return response;
      });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/models.md ───────────────────────────────────────────────

describe("docs/concepts/models.md", () => {
  it("models: Declaring models", () => {
    const compiles = () => {
      // ./lib/schemas.js
      const UserSchema = z.object({ id: z.string(), name: z.string() });
      const PartialUserSchema = UserSchema.pick({ id: true });
      const BoardSchema = z.object({
        id: z.number(),
        owner: UserSchema.nullable(),
      });

      const MODELS = [
        {
          name: "User",
          schema: UserSchema,
          description: "Someone with an account.",
        },
        { name: "PartialUser", schema: PartialUserSchema },
        { name: "Board", schema: BoardSchema },
      ] satisfies ModelDefinition[];

      const server = new ServerBuilder().models(MODELS).build();
      // or: new Server({ models: MODELS }), or server.models(MODELS)
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/plugins.md ──────────────────────────────────────────────

describe("docs/concepts/plugins.md", () => {
  it("plugins: The contract", () => {
    const compiles = () => {
      type MyContextExtensions = { startedAt: number };
      type MyRouteConfigExtensions = { trace?: boolean };
      type MyContextRefinementRules = never; // can add later

      const StartTimePlugin: ServerPlugin<
        MyContextExtensions,
        MyRouteConfigExtensions,
        MyContextRefinementRules
      > = {
        id: "my-app/start-time",
        unique: true,
        apply({ app }) {
          app.use(async (c, next) => {
            Object.assign(c, { startedAt: Date.now() }); // what MyContextExtensions promises
            await next();
          });
        },
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: The four contribution slots › 1. Context extensions", () => {
    const compiles = () => {
      type RatelimitingContext = { ratelimiting: RatelimitingHelpers };
      const plugin: ServerPlugin<RatelimitingContext> = { apply() {} };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: The four contribution slots › 2. Route config extensions", () => {
    const compiles = () => {
      type RouteRatelimitConfig = false | { limit: number; timeframe: number };
      type RatelimitRouteConfigExtension = {
        ratelimit?: RouteRatelimitConfig;
      };
      const plugin: ServerPlugin<{}, RatelimitRouteConfigExtension> = {
        apply() {},
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: The four contribution slots › 2. Route config extensions (reading it in a hook)", () => {
    const compiles = () => {
      type RatelimitRouteConfigExtension = {
        ratelimit?: false | { limit: number; timeframe: number };
      };

      const ratelimitHook: RouteBeforeValidationHook<RatelimitRouteConfigExtension> =
        {
          order: -500,
          run: async (context, routeConfig) => {
            if (routeConfig?.ratelimit === false) return;
            // ... rate-limit logic
          },
        };

      const plugin: ServerPlugin<{}, RatelimitRouteConfigExtension> = {
        apply({ server }) {
          const original = server.routes.addFromCurrentFile.bind(server.routes);
          server.routes.addFromCurrentFile = (definition) =>
            original({
              ...definition,
              beforeValidationHooks: [
                ...(definition.beforeValidationHooks ?? []),
                ratelimitHook,
              ],
            });
        },
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: The four contribution slots › 3. Context refinement rules", () => {
    const compiles = () => {
      // What the snippet leaves open: the auth data and config types.
      type TData = { user: User };
      type AuthRouteConfig = { authentication?: { required?: boolean } };

      type AuthRequiredRule<
        TField extends string,
        TData,
      > = ContextRefinementRule<
        { authentication: { required: true } },
        Record<TField, { authenticated: true; data: TData }>
      >;

      const plugin: ServerPlugin<
        { auth: AuthState<TData> },
        AuthRouteConfig,
        AuthRequiredRule<"auth", TData>
      > = { apply() {} };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: The four contribution slots › 4. HTTP routes / middleware", () => {
    const compiles = () => {
      const plugin: ServerPlugin = {
        apply({ app }) {
          app.get("/@health", (c) => c.json({ ok: true }));
          app.use("/admin/*", adminGuardMiddleware);
        },
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: Pre-validation hooks", () => {
    const compiles = () => {
      const hook: RouteBeforeValidationHook<{ thing?: boolean }> = {
        order: -500, // lower number = earlier
        run: async (context, routeConfig) => {
          // routeConfig is the effective merged config for this route+method.
          if (routeConfig?.thing === false) return;
          // Either return nothing (continue), or return a Response (short-circuit).
        },
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: Pre-validation hooks › Around hooks", () => {
    const compiles = () => {
      const hook: RouteAroundHook = {
        order: 0, // lower number = further out
        run: async (context, routeConfig, next) => {
          const response = await next(); // at most once; or answer yourself
          return response;
        },
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("plugins: Putting it together: a tracing plugin", () => {
    const compiles = () => {
      type TraceContext = { trace: { id: string; sampled: boolean } };
      type TraceConfig = { trace?: { force?: boolean } };
      type TraceRefinement = ContextRefinementRule<
        { trace: { force: true } },
        { trace: { id: string; sampled: true } } // sampled is `true` (literal)
      >;

      // Routes with trace.force: true override the sample decision to always-sampled.
      const forceSampling: RouteBeforeValidationHook<TraceConfig> = {
        order: 0,
        run: (c, routeConfig) => {
          // The middleware below set `c.trace`; Hono's `Context` type doesn't know it.
          if (routeConfig?.trace?.force)
            (c as Context & TraceContext).trace.sampled = true;
        },
      };

      function TracingPlugin(): ServerPlugin<
        TraceContext,
        TraceConfig,
        TraceRefinement
      > {
        return {
          id: "my-app/tracing",
          unique: true,
          apply({ app, server }) {
            // 1. Mount Hono middleware to populate c.trace on every request.
            app.use(async (c, next) => {
              const trace = { id: randomUUID(), sampled: Math.random() < 0.1 };
              Object.assign(c, { trace });
              c.header("x-trace-id", trace.id);
              await next();
            });

            // 2. Wrap addFromCurrentFile to add the hook to every route.
            const original = server.routes.addFromCurrentFile.bind(
              server.routes,
            );
            server.routes.addFromCurrentFile = (definition) =>
              original({
                ...definition,
                beforeValidationHooks: [
                  ...(definition.beforeValidationHooks ?? []),
                  forceSampling,
                ],
              });
          },
        };
      }

      // src/server.ts
      const server = new ServerBuilder().use(TracingPlugin()).build();

      // route file
      server
        .route()
        .get()
        .config({ trace: { force: true } }) // narrows c.trace.sampled to `true`
        .handle((c) => {
          c.trace.id; // string
          c.trace.sampled; // literal `true` thanks to the refinement
          expectTypeOf(c.trace.sampled).toEqualTypeOf<true>();
        });

      // On its own line, `.use()` registers the plugin but leaves `bare`'s type.
      const bare = new Server();
      bare.use(TracingPlugin());
      bare
        .route()
        .get()
        // @ts-expect-error `bare` keeps the type it had, without `trace`
        .config({ trace: { force: true } });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/procedures.md ───────────────────────────────────────────

describe("docs/concepts/procedures.md", () => {
  it("procedures: Definition", () => {
    const compiles = () => {
      // The definition is `defineUserProcedure` at the top of this file.
      const userProcedure = defineUserProcedure();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("procedures: Attaching on a route", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();

      server
        .route()
        .procedure(
          userProcedure({ skipOwnershipCheck: true }), // typed config
          { applyOnMethods: ["get"] },
        ) // anyone may read
        .procedure(
          userProcedure(), // default config
          { applyOnMethods: ["patch"] },
        ) // only the owner may edit
        .get()
        .handle((c) => {
          // c.procedures.user — typed: { id, ... }, not undefined
          return c.procedures.user;
        })
        .patch()
        .body(UpdateUserSchema)
        .handle(async (c) => {
          // The second attachment ran here, with the ownership check.
          return updateUser(c.procedures.user, c.body);
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("procedures: Attaching on a route › Order", () => {
    const compiles = () => {
      // The page's two procedures, as small as they come.
      const authzProcedure = server
        .procedure()
        .handle(() => ({ authz: { scopes: ["billing"] } }));
      const billingProcedure = server.procedure().handle(() => ({}));

      server
        .route()
        .procedure(authzProcedure()) // contributes c.procedures.authz
        .procedure(billingProcedure(), {
          // runs after it, on POST only
          applyOnMethods: ["post"],
        })
        .post()
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("procedures: Common patterns › Resource loader + ownership check", () => {
    const compiles = () => {
      const postProcedure = server
        .procedure()
        .params(z.object({ postId: z.coerce.number() }))
        .throws({ 404: z.void(), 403: { NOT_OWNER: z.void() } })
        .handle(async (c) => {
          const post = await repos.posts.findUnique({
            where: { id: c.params.postId },
          });
          if (!post) throw c.error({ status: 404 });
          if (post.authorId !== c.auth.data.user.id) {
            throw c.error({ status: 403, code: "NOT_OWNER" });
          }
          return { post };
        });

      // usage
      server
        .route()
        .procedure(postProcedure())
        .patch()
        .body(EditSchema)
        .handle((c) => updatePost(c.procedures.post, c.body));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("procedures: Common patterns › Feature-flag gate", () => {
    const compiles = () => {
      const featureProcedure = server
        .procedure()
        .config<{ flag: string }>()
        .throws({ 404: z.void() })
        .handle(async (c) => {
          const enabled = await featureFlags.isEnabled(
            c.config.flag,
            c.auth.data.user.id,
          );
          if (!enabled) throw c.error({ status: 404 });
          return {};
        });

      // usage
      server
        .route()
        .procedure(featureProcedure({ flag: "experimental-payments" }))
        .get()
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("procedures: Common patterns › Procedure that contributes typed data", () => {
    const compiles = () => {
      const orgProcedure = server
        .procedure()
        .config<{ allowGuest?: boolean }>()
        .params(z.object({ orgId: z.coerce.number() }))
        .throws({ 403: { NOT_A_MEMBER: z.void() } })
        .handle(async (c) => {
          const membership = await repos.memberships.find({
            orgId: c.params.orgId,
            userId: c.auth.data?.user.id,
          });
          if (!membership && !c.config.allowGuest) {
            throw c.error({ status: 403, code: "NOT_A_MEMBER" });
          }
          return {
            org: await repos.orgs.find(c.params.orgId),
            role: membership?.role ?? "guest",
          };
        });

      // usage
      server
        .route()
        .procedure(orgProcedure())
        .get()
        .handle((c) => ({
          org: c.procedures.org,
          role: c.procedures.role,
        }));
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/response-envelope.md ────────────────────────────────────

describe("docs/concepts/response-envelope.md", () => {
  it("response-envelope: 1. Implicit return — match the declared status", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .response(UserSchema) // -> single, default 200
        .handle(() => ({ id: 1, name: "Ada" }));

      server
        .route()
        .get()
        .response({ 200: UserSchema, 201: NewUserSchema })
        .handle(() => ({ id: 1, name: "Ada" })); // sends 200 with UserSchema
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: 2. Explicit c.response({ status, data })", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .response({ 200: UserSchema, 201: NewUserSchema })
        .handle((c) =>
          freshlyCreated
            ? c.response({
                status: 201,
                data: { id: 1, name: "Ada", invitedAt: "2026-01-01" },
              })
            : c.response({ status: 200, data: { id: 1, name: "Ada" } }),
        );

      server
        .route()
        .get()
        .response({ 204: z.void() })
        .handle((c) => c.response({ status: 204, data: undefined }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: 3. Returning a raw Response", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .handle((c) => c.text("ping")); // raw text/plain
      server
        .route()
        .get()
        .handle((c) => c.json({ raw: true })); // still wrapped in the success envelope
      server
        .route()
        .get()
        .handle(
          () =>
            new Response("hello", {
              headers: { "content-type": "text/plain" },
            }),
        );
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: How to fail › Shorthand throw <status>", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.coerce.number() }))
        .get()
        .throws({ 404: z.void() })
        .handle(async (c) => {
          const user = await db.users.find(c.params.id);
          if (!user) throw 404;
          return user;
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: How to fail › Typed throw c.error({ ... })", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .throws({
          401: {
            INVALID_CREDENTIALS: { message: "Invalid email or password." },
            EXPIRED: { message: "Session expired." },
          },
          409: {
            message: "Conflict.",
            data: z.object({ existingId: z.number() }),
          },
        })
        .handle(async (c) => {
          throw c.error({ status: 401, code: "INVALID_CREDENTIALS" }); // valid
          throw c.error({ status: 401, code: "EXPIRED" }); // valid
          // @ts-expect-error the page: compile error
          throw c.error({ status: 401, code: "TYPO" }); // compile error
          throw c.error({ status: 409, data: { existingId: 7 } }); // valid (data validated)
          // @ts-expect-error the page: compile error
          throw c.error({ status: 999 }); // compile error
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: Low-level helpers", () => {
    const compiles = () => {
      const handler = () => {
        // success
        return createApiJsonSuccessResponse({ user: { id: 1 } });
        // -> 200 { "code": "SUCCESS", "message": "OK", "data": { "user": { "id": 1 } } }

        return createApiJsonSuccessResponse({ pending: true }, { status: 202 });
        // -> 202

        // error
        return createApiJsonErrorResponse(403, {
          code: "FORBIDDEN",
          message: "Internal endpoint.",
        });
        // -> 403 { "code": "FORBIDDEN", "message": "Internal endpoint." }

        // body-only (no Response wrapper) — for when you want to set headers yourself
        const body: ApiJsonSuccessBody = buildApiJsonSuccessBody(
          { ok: true },
          200,
        );
      };
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("response-envelope: Body type re-exports", () => {
    const compiles = () => {
      // import type { ApiJsonSuccessBody, ApiJsonErrorBody } from "pumice.js";
      type Bodies = [ApiJsonSuccessBody, ApiJsonErrorBody];
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/route-builder.md ────────────────────────────────────────

describe("docs/concepts/route-builder.md", () => {
  it("route-builder: Route-scoped stages › .params(zodObject)", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.coerce.number().int().positive() }))
        .get()
        .handle((c) => c.params.id) // typed as number
        .delete()
        .handle((c) => c.params.id);
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Route-scoped stages › .config(routeConfig)", () => {
    const compiles = () => {
      server
        .route()
        .config({
          authentication: { required: true }, // AuthenticationPlugin
          ratelimit: { limit: 10, timeframe: 60_000 }, // RatelimitPlugin
          exposeClient: false, // ClientGenerationPlugin
          docs: { tags: ["internal"], group: "Admin" }, // DocsPlugin
        })
        .get()
        .handle((c) => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Route-scoped stages › .procedure(factory, applyOptions?)", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();
      server
        .route()
        .procedure(userProcedure({ skipOwnershipCheck: true }), {
          applyOnMethods: ["get"],
        })
        .get()
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Method-scoped stages › .throws(schemaMap)", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .throws({
          404: z.void(), // empty 404 body
          409: { message: "Conflict", data: z.object({}) }, // descriptor
          401: {
            INVALID_CREDENTIALS: { message: "Bad credentials" }, // code map
            EXPIRED: { message: "Token expired" },
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: The handler context c", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();
      const bodySchema = z.object({ name: z.string() });
      const querySchema = z.object({ page: z.coerce.number() });
      const paramsSchema = z.object({ userId: z.coerce.number() });

      server
        .route()
        .params(paramsSchema)
        .procedure(userProcedure())
        .post()
        .body(bodySchema)
        .query(querySchema)
        .handle(async (c) => {
          c.body; // z.infer<typeof bodySchema>
          c.query; // z.infer<typeof querySchema>
          c.params; // z.infer<typeof paramsSchema>
          c.procedures.user; // contributed by userProcedure
          c.auth.data; // non-undefined when authentication.required is true
          c.ratelimiting.peek(); // helpers from RatelimitPlugin
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: The handler context c › Three ways to send a response", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .response({ 200: UserSchema, 201: UserSchema })
        .handle((c) => {
          // 1. Implicit return — sent as 200, typed by `response[200]`
          return { id: 1, name: "Ada" };

          // 2. Explicit status / data picker
          return c.response({ status: 201, data: { id: 1, name: "Ada" } });

          // 3. Returning a raw Response — bypasses the envelope entirely
          return new Response("raw", { status: 202 });
          // (c.json(payload) is wrapped in the success envelope like a plain return)
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: The handler context c › Two ways to fail", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .throws({
          404: z.void(),
          409: { STATE_CONFLICT: { data: z.object({ state: z.string() }) } },
        })
        .handle((c) => {
          // 1. Shorthand throw — matches throws[<status>]; must be z.void()
          throw 404;

          // 2. Explicit error
          throw c.error({
            status: 409,
            code: "STATE_CONFLICT",
            data: { state: "draft" },
            message: "Cannot publish a draft.",
          });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Multiple methods on the same path", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();

      // src/routes/users/[userId]/route.ts
      server
        .route()
        .procedure(userProcedure()) // declares and loads `userId`
        .get()
        .response(UserSchema)
        .handle(async (c) => c.procedures.user)
        .patch()
        .body(UpdateUserSchema)
        .response(UserSchema)
        .handle(async (c) => updateUser(c.procedures.user, c.body))
        .delete()
        .response(z.void())
        .handle(async (c) => {
          await deleteUser(c.procedures.user);
          return c.response({ status: 204, data: undefined });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Common patterns › Body + response + typed errors", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .describe("Create user")
        .body(z.object({ name: z.string(), email: z.email() }))
        .response({ 201: UserSchema })
        .throws({
          409: { EMAIL_TAKEN: { message: "Email already registered" } },
        })
        .handle(async (c) => {
          const existing = await db.users.findByEmail(c.body.email);
          if (existing) {
            throw c.error({ status: 409, code: "EMAIL_TAKEN" });
          }
          const user = await db.users.create(c.body);
          return c.response({ status: 201, data: user });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Common patterns › Status map response", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .response({
          200: z.object({ user: UserSchema }),
          202: z.object({ enqueued: z.literal(true) }),
        })
        .handle(async (c) => {
          if (heavy)
            return c.response({ status: 202, data: { enqueued: true } });
          return { user: await getUser() }; // -> 200
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("route-builder: Common patterns › Optional schema + manual response shape", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .query(z.object({ raw: z.coerce.boolean().optional() }))
        .handle((c) => {
          if (c.query.raw) return Response.json({ ok: true }); // raw, no envelope
          return { ok: true }; // wrapped envelope
        });
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/routing.md ──────────────────────────────────────────────

describe("docs/concepts/routing.md", () => {
  it("routing: Dynamic segments", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.coerce.number().int().positive() }))
        .get()
        .handle((c) => c.params.id); // number
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("routing: Dynamic segments › Multiple params in one URL", () => {
    const compiles = () => {
      server
        .route()
        .params(
          z.object({
            userId: z.coerce.number(),
            postId: z.coerce.number(),
          }),
        )
        .get()
        .handle((c) => ({ userId: c.params.userId, postId: c.params.postId }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("routing: Discovery options", () => {
    const compiles = () => {
      new ServerBuilder()
        .rootDir(resolve(__dirname, "..")) // default: <cwd>/src
        .basePath("api") // default: "routes"
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("routing: Discovery options › Build-vs-dev rooting", () => {
    const compiles = () => {
      const __dirname = dirname(fileURLToPath(import.meta.url));

      const server = new ServerBuilder()
        .rootDir(resolve(__dirname)) // src/ in dev, dist/src/ after build
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/server.md ───────────────────────────────────────────────

describe("docs/concepts/server.md", () => {
  it("server: Direct construction", () => {
    const compiles = () => {
      const server = new Server({
        basePath: "routes", // default: "routes"
        rootDir: process.cwd() + "/src", // default: <cwd>/src
        config: {
          routes: {
            // server-wide defaults
          },
        },
      })
        // Then plugins / config layer on:
        .use(new LoggerPlugin())
        .use(AuthenticationPlugin({ authenticator }))
        .config({ routes: { authentication: { required: true } } });

      server
        .route()
        .get()
        .handle((c) => c.auth.data.user);
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Fluent construction (ServerBuilder)", () => {
    const compiles = () => {
      const server = new ServerBuilder()
        .basePath("routes")
        .rootDir(import.meta.dirname)
        .use(new LoggerPlugin())
        .use(AuthenticationPlugin({ authenticator }))
        .config({ routes: { authentication: { required: true } } })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Lifecycle › listen() phase", () => {
    const compiles = async () => {
      await server.listen({ port: 3000 });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Lifecycle › close() — stopping gracefully", () => {
    const compiles = () => {
      process.once("SIGTERM", async () => {
        await server.close();
        process.exit(0);
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Lifecycle › load() and fetch() — without a port", () => {
    const compiles = async () => {
      await server.load(); // plugins + route discovery, once; resolves to the URL paths
      const res = await server.fetch(new Request("http://test/users/1"));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Configuration", () => {
    const compiles = () => {
      server.config({
        routes: {
          authentication: { required: true }, // from AuthenticationPlugin
          ratelimit: { limit: 100, timeframe: 60_000 }, // from RatelimitPlugin
          exposeClient: true, // from ClientGenerationPlugin
          docs: { tags: ["internal"] }, // from DocsPlugin
        },
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("server: Registering plugins", () => {
    const compiles = () => {
      const server = new Server();

      server
        .use(new CorsPlugin({ origin: "*" }))
        .use(AuthenticationPlugin({ authenticator }))
        .use(RatelimitPlugin())
        .use(ClientGenerationPlugin())
        .use(DocsPlugin({ tags: [], groups: [] }));
    };
    expect(compiles).toBeTypeOf("function");
  });
});

// ─── docs/concepts/streaming.md ────────────────────────────────────────────

describe("docs/concepts/streaming.md", () => {
  it("streaming: A route that streams", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.string() }))
        .get()
        .stream({
          progress: z.object({ percent: z.number() }),
          done: z.object({ url: z.string() }),
        })
        .throws({ 404: { NO_EXPORT: { message: "No such export." } } })
        .handle(async function* (c) {
          const job = await findExport(c.params.id);
          if (!job) throw c.error({ status: 404, code: "NO_EXPORT" });

          for await (const percent of job.run(c.signal)) {
            yield { event: "progress", data: { percent } };
          }
          yield { event: "done", data: { url: job.url } };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("streaming: Declaring events › returning an async iterable", () => {
    const compiles = () => {
      server
        .route()
        .params(z.object({ id: z.string() }))
        .get()
        .stream({ order: z.object({ id: z.string() }) })
        .handle(async (c) => watchOrders(c.params.id, c.signal));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("streaming: When it ends", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .stream({ item: z.object({ id: z.string() }) })
        .handle(async function* (c) {
          const feed = await openFeed();
          try {
            for await (const item of feed.items(c.signal)) {
              yield { event: "item", data: item };
            }
          } finally {
            await feed.close();
          }
        });
    };
    expect(compiles).toBeTypeOf("function");
  });
});
