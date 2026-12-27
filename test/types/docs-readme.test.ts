/**
 * Every TypeScript example of the README, compiled.
 *
 * Each `it` holds one example, copied as the README writes it, inside a
 * function that is never called: the compiler checks it, Vitest only sees a
 * function. What an example leaves implicit (the shared `server`, imports, the
 * app's `db` and helpers) is declared here.
 */
/* eslint-disable @typescript-eslint/no-unused-vars -- examples are copied as the docs write them */
import { describe, expect, it } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AuthenticationPlugin,
  ClientGenerationPlugin,
  CorsPlugin,
  createApiJsonErrorResponse,
  createApiJsonSuccessResponse,
  DocsPlugin,
  IdempotencyPlugin,
  LoggerPlugin,
  RatelimitPlugin,
  RequestIdPlugin,
  ServerBuilder,
  z,
  type InferPluginContext,
  type RatelimitPluginOptions,
  type RatelimitStore,
  type ServerPlugin,
} from "pumice.js";

// ─── What the examples assume of the app ───────────────────────────────────

type User = {
  id: number;
  name: string;
  email: string;
  role: "user" | "admin";
  isStaff: boolean;
  tier: "free" | "pro";
};

declare const db: {
  users: {
    find(id: number): Promise<User | undefined>;
  };
};
declare const repos: {
  users: {
    findUnique(query: { where: { id: number } }): Promise<User | null>;
    delete(query: { where: { id: number } }): Promise<User>;
  };
};
declare function checkPassword(
  email: string,
  password: string,
): Promise<boolean>;
declare function runExport(signal: AbortSignal): AsyncIterable<number>;

const authPlugin = AuthenticationPlugin<"auth", { user: User }>({
  authenticator: () => ({ authenticated: false }),
});

/** The server the route, procedure and middleware examples register on. */
const server = new ServerBuilder()
  .use(authPlugin)
  // README › RatelimitPlugin › Dynamic limits: callbacks typed with the auth context
  .use(RatelimitPlugin<InferPluginContext<typeof authPlugin>>())
  .use(IdempotencyPlugin())
  .use(ClientGenerationPlugin())
  .use(
    DocsPlugin({
      tags: [{ name: "auth", label: "Authentication", color: "#22c55e" }],
    }),
  )
  .use(RequestIdPlugin())
  .config({ routes: { authentication: { required: true } } })
  .build();

const UserSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  email: z.email(),
});
const BoardSchema = z.object({ id: z.number(), name: z.string() });

/**
 * README › Procedures › Definition (`src/procedures/user.ts`). Never called:
 * the examples that attach `userProcedure` call it inside their own
 * never-called function, as a route file imports it.
 */
const defineUserProcedure = () =>
  server
    .procedure()
    .config<{ skipOwnershipCheck?: boolean }>()
    .params(z.object({ userId: z.coerce.number().int().positive() }))
    .throws({
      404: { message: "User not found." },
      403: { NOT_YOURS: { message: "This isn't your account." } },
    })
    .handle(async (c) => {
      const user = await repos.users.findUnique({
        where: { id: c.params.userId },
      });
      if (!user) throw c.error({ status: 404 });

      if (!c.config.skipOwnershipCheck && user.id !== c.auth.data.user.id) {
        throw c.error({ status: 403, code: "NOT_YOURS" });
      }

      return { user }; // contributes c.procedures.user
    });

describe("README", () => {
  it("README: Quick Start › 1. Create a shared server", () => {
    const compiles = () => {
      const server = new ServerBuilder()
        .use(new LoggerPlugin())
        .use(new CorsPlugin({ origin: "*" }))
        .config({
          routes: {/* server-wide route defaults */},
        })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Quick Start › 2. Boot it", () => {
    const compiles = async () => {
      const __dirname = dirname(fileURLToPath(import.meta.url));

      // Match route discovery to the current runtime tree
      // (src in dev, dist/src after build).
      await server
        .config({}) // any additional runtime config
        .listen({ port: 3000 });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Quick Start › 2. Boot it (without a port)", () => {
    const compiles = async () => {
      await server.load();
      const res = await server.fetch(new Request("http://test/users/1"));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Quick Start › 3. Write a route file", () => {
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
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: File-Based Routing › Discovery options", () => {
    const compiles = () => {
      new ServerBuilder()
        .rootDir(resolve(__dirname)) // default: <cwd>/src
        .basePath("routes") // default: "routes"
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Route Builder", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();
      // The slices the `.schema({ ... })` shorthand below names.
      const body = z.object({});
      const query = z.object({});
      const headers = z.object({});
      const response = z.object({});
      const throws = { 404: z.void() };

      server
        .route()
        // Route-wide config (cascades to every method on this builder)
        .config({/* RouteConfig<...> */})
        // Route-wide params (merged with procedure params; route wins on key collisions)
        .params(z.object({/* ... */}))
        // Attach a procedure (optional, may be called multiple times)
        .procedure(userProcedure({/* config */}), { applyOnMethods: ["get"] })
        // ─── Pick a method ─────────────────────────────
        .post() // or .get(), .put(), .patch(), .delete(), .options(), .any()
        .describe("Human-readable description")
        .config({/* method-level overrides */})
        // ─── Declare the contract ─────────────────────
        .body(z.object({/* ... */})) // not on .get()
        .query(z.object({/* ... */}))
        .headers(z.object({/* ... */}))
        .response(z.object({/* ... */})) // or { 200: ..., 201: ... }
        .throws({
          404: z.void(),
          409: {/* ... */},
        })
        .file({/* FileConfig */}) // one upload; .files({ /* FilesConfig */ }) for several
        // Or drop all of the above into one call:
        .schema({ body, query, headers, response, throws })
        // ─── Handle it ────────────────────────────────
        .handle((c) => {
          // c.body, c.query, c.headers, c.params, c.file (c.files) — all fully typed
          // c.procedures.<name>    — values contributed by procedures
          // c.auth                 — contributed by AuthenticationPlugin
          return {/* typed by the response schema (not checked at runtime) */};
        })
        // Chain another method on the SAME path
        .get()
        .query(z.object({}))
        .handle(() => ({}));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Route Builder › Returning & throwing", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .response({
          200: z.object({ id: z.number(), name: z.string() }),
          201: z.object({ id: z.number(), name: z.string() }),
        })
        .throws({
          404: z.void(),
          409: { STATE_CONFLICT: { data: z.object({ state: z.string() }) } },
        })
        .handle((c) => {
          // 1. Implicit return — typed by `response[200]`; not validated or stripped at runtime
          return { id: 1, name: "Ada" }; // -> 200 by default

          // 2. Explicit response with status picker
          return c.response({ status: 201, data: { id: 1, name: "Ada" } });

          // 3. Shorthand error throws
          throw 404; // -> matched against throws[404] (z.void())
          throw c.error({
            status: 409,
            code: "STATE_CONFLICT",
            data: { state: "draft" },
            message: "...",
          });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Procedures › Definition", () => {
    const compiles = () => {
      // The definition is `defineUserProcedure` at the top of this file.
      const userProcedure = defineUserProcedure();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Procedures › Attach on a route", () => {
    const compiles = () => {
      const userProcedure = defineUserProcedure();
      // src/routes/users/[userId]/route.ts
      server
        .route()
        .procedure(
          userProcedure({ skipOwnershipCheck: true }), // typed config
          { applyOnMethods: ["get"] },
        ) // runs on GET only
        .get()
        .handle((c) => c.procedures.user) // the user it returned, typed
        .delete()
        .handle(async (c) => {
          // No `c.procedures.user` here: the procedure doesn't run on DELETE.
          // Its params still apply, since they're part of the URL.
          await repos.users.delete({ where: { id: c.params.userId } });
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Middleware › Definition", () => {
    const compiles = () => {
      server
        .middleware()
        .describe("Staff-only guard")
        .throws({ 403: { STAFF_ONLY: { message: "Staff access required." } } })
        .handle(async (c, next) => {
          if (c.auth.data.user.role !== "admin") {
            throw c.error({ status: 403, code: "STAFF_ONLY" });
          }
          return next();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › CorsPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(
        new CorsPlugin({
          origin: "*",
          allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        }),
      );
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › LoggerPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(new LoggerPlugin(/* options */));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RequestIdPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(RequestIdPlugin()).use(new LoggerPlugin());
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › AuthenticationPlugin", () => {
    const compiles = () => {
      type CurrentUser = { id: string; role: "user" | "admin" };

      const authPlugin = AuthenticationPlugin<"auth", CurrentUser>({
        field: "auth",
        authenticator: async (c) => {
          const header = c.req.header("authorization");
          if (!header?.startsWith("Bearer ")) return { authenticated: false };
          const token = header.slice("Bearer ".length);
          return { authenticated: true, data: { id: token, role: "user" } };
        },
      });

      const server = new ServerBuilder()
        .use(authPlugin)
        .config({ routes: { authentication: { required: true } } })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › AuthenticationPlugin › Opt a single route out", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .config({ authentication: { required: false } })
        .handle(() => ({ ok: true }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin", () => {
    const compiles = () => {
      new ServerBuilder()
        .use(RatelimitPlugin())
        .config({ routes: { ratelimit: { limit: 100, timeframe: 60_000 } } })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Algorithms", () => {
    const compiles = () => {
      // Fixed window (no algorithm field needed)
      server
        .route()
        .get()
        .config({ ratelimit: { limit: 60, timeframe: 60_000 } })
        .handle(() => "ok");

      // Token bucket — `burst` only available on this variant
      server
        .route()
        .get()
        .config({
          ratelimit: {
            algorithm: "token-bucket",
            limit: 60, // refill rate (tokens per timeframe)
            timeframe: 60_000,
            burst: 120, // max bucket capacity
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Scope and respectParams", () => {
    const compiles = () => {
      // /users/[id]: each user gets their own 10/min budget (default behavior)
      server
        .route()
        .get()
        .config({ ratelimit: { limit: 10, timeframe: 60_000 } })
        .handle(() => "ok");

      // /images/[id]: whole route shares 10/min, regardless of id
      server
        .route()
        .get()
        .config({
          ratelimit: { limit: 10, timeframe: 60_000, respectParams: false },
        })
        .handle(() => "ok");

      // Per-user (auth) limits, falling back to per-IP for anonymous traffic
      server
        .route()
        .get()
        .config({
          ratelimit: {
            limit: 100,
            timeframe: 60_000,
            scope: { by: "user", fallback: "ip" },
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Dynamic limits", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .config({
          ratelimit: {
            limit: (c) => (c.auth.data?.user.tier === "pro" ? 1000 : 100),
            timeframe: 60_000,
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Multiple stacked rules", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .config({
          ratelimit: {
            rules: [
              { name: "burst", limit: 10, timeframe: 1_000 }, // 10/sec
              { name: "hourly", limit: 1000, timeframe: 3_600_000 }, // 1000/hr
            ],
          },
        })
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Runtime helpers", () => {
    const compiles = () => {
      // `n?` and `ms` stand for an optional count and a duration.
      const n: number | undefined = undefined;
      const ms = 60_000;
      server
        .route()
        .get()
        .handle((c) => {
          c.ratelimiting.consume(n); // increment by N (default 1)
          c.ratelimiting.block(ms); // hard-block this scope for `ms` ms
          c.ratelimiting.reset(); // wipe counters and any active block
          c.ratelimiting.peek(); // { limit, remaining, resetAt }

          // Target a single named rule
          c.ratelimiting("burst").reset();
          return "ok";
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › manual mode (failed-login throttling)", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .config({
          ratelimit: {
            scope: "ip",
            limit: 5,
            timeframe: 60_000,
            manual: true, // hook checks the bucket but doesn't auto-consume
          },
        })
        .body(z.object({ email: z.string(), password: z.string() }))
        .throws({ 401: { INVALID_CREDENTIALS: z.void() } })
        .handle(async (c) => {
          const ok = await checkPassword(c.body.email, c.body.password);
          if (!ok) {
            await c.ratelimiting.consume();
            const { remaining } = await c.ratelimiting.peek();
            if (remaining === 0) {
              await c.ratelimiting.block(60 * 60_000); // 1h lockout
            }
            throw c.error({ status: 401, code: "INVALID_CREDENTIALS" });
          }
          await c.ratelimiting.reset(); // clear failed-attempt counter on success
          return { ok: true };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Disabling", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .config({ ratelimit: false })
        .handle(() => "ok"); // shorthand
      server
        .route()
        .get()
        .config({
          ratelimit: {
            rules: [{ limit: 10, timeframe: 1_000 }],
            disabled: true,
          },
        }) // drop the whole stack
        .handle(() => "ok");
      server
        .route()
        .get()
        .config({ ratelimit: { limit: 10, timeframe: 1_000, disabled: true } }) // drop a single rule
        .handle(() => "ok");
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Custom store", () => {
    const compiles = () => {
      const redisStore: RatelimitStore = {
        async get(key) {
          /* HGETALL */
          return undefined;
        },
        async set(key, record) {
          /* HSET + EXPIRE */
        },
        async delete(key) {
          /* DEL */
        },
      };

      new ServerBuilder().use(RatelimitPlugin({ store: redisStore }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › RatelimitPlugin › Plugin options", () => {
    const compiles = () => {
      // The option values the README names, as an app would hold them.
      const {
        store,
        defaultAlgorithm,
        trustProxy,
        clientIp,
        userId,
        hookOrder,
        headers,
        onLimitReached,
      } = {} as Required<RatelimitPluginOptions>;

      RatelimitPlugin({
        store, // default: InMemoryRatelimitStore
        defaultAlgorithm, // default: "fixed-window"
        trustProxy, // default: false — key on the socket address, ignore X-Forwarded-For
        clientIp, // custom resolver, replaces the socket / trustProxy logic
        userId, // default: c.auth?.data?.user?.id
        hookOrder, // default: -500 (after AuthenticationPlugin)
        headers, // "standard" | "legacy" | "both" | false; default: "standard"
        onLimitReached, // override the 429 response body
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › IdempotencyPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(IdempotencyPlugin());

      server
        .route()
        .post()
        .config({ idempotency: { required: true } })
        .handle(() => ({ ok: true }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › ClientGenerationPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(
        ClientGenerationPlugin({
          path: "/@client",
          authenticator: async (c) => ({
            allow: c.req.header("x-internal") === "...",
          }),
        }),
      );
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › ClientGenerationPlugin › Hide individual routes", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .config({ exposeClient: false })
        .handle(() => ({ ok: true }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Built-in Plugins › DocsPlugin", () => {
    const compiles = () => {
      new ServerBuilder().use(
        DocsPlugin({
          tags: [
            { name: "auth", label: "Authentication", color: "#22c55e" },
            { name: "internal", label: "Internal", color: "#64748b" },
          ],
          groups: [
            { name: "API", label: "Public API" },
            { name: "Auth", parent: "API", match: { pathPrefix: "/auth" } },
            { name: "Ops", match: { tag: "internal" } },
          ],
        }),
      );

      server
        .route()
        .config({ docs: { tags: ["auth"], summary: "Sign in" } })
        .post()
        .handle(() => ({ ok: true }));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Custom Plugins", () => {
    const compiles = () => {
      const StartTimePlugin: ServerPlugin<{ startedAt: number }> = {
        id: "my-app/start-time",
        unique: true,
        apply({ app }) {
          app.use(async (c, next) => {
            Object.assign(c, { startedAt: Date.now() }); // what the type promises
            await next();
          });
        },
      };

      // Now c.startedAt: number is available on every route
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Streaming", () => {
    const compiles = () => {
      server
        .route()
        .get()
        .stream({ progress: z.object({ percent: z.number() }), done: z.void() })
        .handle(async function* (c) {
          for await (const percent of runExport(c.signal)) {
            yield { event: "progress", data: { percent } };
          }
          yield { event: "done" };
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: File Uploads", () => {
    const compiles = () => {
      server
        .route()
        .post()
        .file({
          fieldName: "avatar",
          maxSize: 2 * 1024 * 1024,
          allowedTypes: ["image/png", "image/jpeg"],
        })
        .handle((c) => {
          // c.file: { name, size, type, buffer, ... }
          return { filename: c.file.name };
        });

      server
        .route()
        .post()
        .files({ fieldName: "attachments", maxCount: 5 })
        .handle((c) => c.files.map((f) => f.name));
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Server Config", () => {
    const compiles = () => {
      new ServerBuilder()
        .config({
          routes: {
            authentication: { required: true },
            bodyLimit: 512 * 1024, // bytes; default 1 MiB
            // ...any RouteConfigExtensions contributed by plugins
          },
        })
        .build();
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Models", () => {
    const compiles = () => {
      new ServerBuilder()
        .models([
          {
            name: "User",
            schema: UserSchema,
            description: "Someone with an account.",
          },
          { name: "Board", schema: BoardSchema },
        ])
        .build();

      server
        .route()
        .get()
        .response(z.array(UserSchema))
        .handle(() => []);
      // -> { "type": "array", "items": { "$ref": "#/models/User" } }

      server
        .route()
        .get()
        .response(UserSchema.extend({ isMe: z.boolean() }))
        .handle(() => ({ id: 1, name: "Ada", email: "a@b.c", isMe: true }));
      // -> { "allOf": [{ "$ref": "#/models/User" }, { "type": "object", "properties": { "isMe": … } }] }
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("README: Response Envelopes (low-level)", () => {
    const compiles = () => {
      const success = () => {
        return createApiJsonSuccessResponse({ ok: true }, { status: 200 });
      };
      const error = () => {
        return createApiJsonErrorResponse(403, {
          code: "FORBIDDEN",
          message: "...",
        });
      };
    };
    expect(compiles).toBeTypeOf("function");
  });
});
