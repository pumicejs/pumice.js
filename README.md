<img src="./.github/banner.svg" alt="pumice" width="100%">

# pumice.js

A file-system based, end-to-end typed server framework for Node.js — built on
[Hono](https://hono.dev/) and [Zod](https://zod.dev/).

Write a folder of route files, get a validated, typed, introspectable HTTP
API without ceremony.

> **Looking for the full guide?** The [`docs/`](./docs/) folder contains
> the long-form documentation — concept pages for routing / route builder /
> procedures / middleware / plugins, and a dedicated page for every shipped
> plugin (CORS, Logger, Authentication, Ratelimit, ClientGeneration,
> [DocsPlugin](./docs/plugins/docs.md)). Start with
> [docs/README.md](./docs/README.md).

---

## Highlights

- **File-system routing** — `src/routes/**` becomes your URL tree. Dynamic
  segments (`[id]`), static-beats-dynamic priority, and routing groups
  (`(auth)`) for organization without URL pollution.
- **Fluent, fully typed route builder** — `server.route().params().post().body().response().throws().handle(...)`. Body, query, headers, params and thrown errors are validated at runtime; the response schema types the handler and feeds the docs and client, but responses are **not** validated or stripped at runtime.
- **Procedures** — reusable, typed request-time logic (auth checks, resource
  loading) that merge params with routes and contribute typed values to
  `c.procedures`.
- **Middleware** — directory-scoped `(c, next)` middleware via
  `middleware.ts` / `*.mw.ts`. Respects routing groups and declares its
  errors like a route.
- **Plugins** — first-class extension model with typed context contributions,
  route config extensions, and context refinements. Ships with CORS, logger,
  authentication, rate limiting, request IDs, idempotency keys, and the client
  and docs manifests.
- **Typed response envelope** — uniform success/error JSON shape
  (`{ code, message, data }`), with `c.returns(...)`, `c.response(...)`, and
  `c.error(...)` helpers that stay aligned with the declared schemas.
- **Typed streaming** — `.stream({ progress: ..., done: ... })` and an async
  generator send server-sent events, with typed events and errors.
- **Client manifest** — introspect every route, method, and schema at runtime
  for codegen tooling.
- **Models** — declare `User` once; the manifests describe it once and every
  route schema that returns it (or extends it) points there.
- **File uploads** — `.file()` and `.files()` schema slices with type-safe
  access to parsed multipart uploads.

---

## Installation

```bash
npm install pumice.js zod hono
```

`zod` (4.5 or later) and `hono` are peer dependencies, so your app and the
framework share one copy of each. `pumice.js` re-exports `z` from Zod for convenience.
Requires Node.js 22 or later.

---

## Quick Start

### 1. Create a shared server

```ts
// src/server.ts
import { ServerBuilder, LoggerPlugin, CorsPlugin } from "pumice.js";

export const server = new ServerBuilder()
  .use(new LoggerPlugin())
  .use(new CorsPlugin({ origin: "*" }))
  .config({ routes: { /* server-wide route defaults */ } })
  .build();
```

### 2. Boot it

```ts
// src/index.ts
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { server } from "./server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Match route discovery to the current runtime tree
// (src in dev, dist/src after build).
await server
  .config({}) // any additional runtime config
  .listen({ port: 3000 });
```

> Under the hood, `server.listen()` discovers every file under
> `<rootDir>/<basePath>` (defaults: `<cwd>/src/routes`), registers the
> routes it finds, and resolves once the port is bound. `server.close()`
> stops it gracefully: new connections are refused, requests under way
> finish.
>
> To use the server without a port (tests, other runtimes), call
> `await server.load()` and send requests through `server.fetch(request)`:
>
> ```ts
> await server.load();
> const res = await server.fetch(new Request("http://test/users/1"));
> ```

### 3. Write a route file

```ts
// src/routes/users/[id]/route.ts
import { z } from "pumice.js";
import { server } from "../../../server.js";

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
```

---

## File-Based Routing

Routes are discovered from `<rootDir>/<basePath>` (defaults: `<cwd>/src` and
`routes`). Any `.ts`/`.js`/`.mts`/`.cts`/`.mjs`/`.cjs` file under that tree
can register routes.

```
src/routes/
  route.ts                     -> /
  users/
    route.ts                   -> /users
    [id]/
      route.ts                 -> /users/:id
      posts/
        [postId]/route.ts      -> /users/:id/posts/:postId
```

### Conventions

| File / folder name | Meaning |
|---|---|
| `route.ts` or `index.ts` | Route handler file (treated as the path's leaf) |
| `[param]` | Dynamic URL segment → `:param` |
| `(group)` | **Routing group** — directory boundary for organization, middleware scope, and file grouping. **Stripped from URL.** |
| `middleware.ts` | Directory-scoped middleware |
| `*.mw.ts` | Directory-scoped middleware (suffix form) |

### Routing groups

Use parentheses to group routes without changing URLs:

```
src/routes/
  (public)/
    health/route.ts            -> /health
  (auth)/
    middleware.ts              -> guards everything inside (auth)
    users/[id]/route.ts        -> /users/:id
    posts/route.ts             -> /posts
```

`(public)` and `(auth)` are scope markers only — they never appear in request
URLs. Middlewares inside them apply **only** to their subtree.

### Static-over-dynamic priority

When a static path and a dynamic path could both match, the static one wins:

```
src/routes/users/me/route.ts       -> /users/me   (matches first)
src/routes/users/[id]/route.ts     -> /users/:id  (catch-all fallback)
```

Discovery sorts files so that at every directory level, static segments
register before dynamic ones — no action needed from you.

### Discovery options

```ts
new ServerBuilder()
  .rootDir(resolve(__dirname))      // default: <cwd>/src
  .basePath("routes")               // default: "routes"
  .build();
```

---

## Route Builder

Every route is declared through a fluent chain. Stages are ordered so only
the calls that can work compile at each step: a body on a GET, `.file()` with
`.files()`, `.stream()` with `.response()` or with no events, a params, query
or headers schema that can't take an object, or `idempotency` in a GET's own
`.config()` is a compile error that says why.

```ts
server
  .route()
  // Route-wide config (cascades to every method on this builder)
  .config({ /* RouteConfig<...> */ })
  // Route-wide params (merged with procedure params; route wins on key collisions)
  .params(z.object({ /* ... */ }))
  // Attach a procedure (optional, may be called multiple times)
  .procedure(userProcedure({ /* config */ }), { applyOnMethods: ["get"] })
  // ─── Pick a method ─────────────────────────────
  .post()                           // or .get(), .put(), .patch(), .delete(), .options(), .any()
  .describe("Human-readable description")
  .config({ /* method-level overrides */ })
  // ─── Declare the contract ─────────────────────
  .body(z.object({ /* ... */ }))    // not on .get()
  .query(z.object({ /* ... */ }))
  .headers(z.object({ /* ... */ }))
  .response(z.object({ /* ... */ }))        // or { 200: ..., 201: ... }
  .throws({ 404: z.void(), 409: { /* ... */ } })
  .file({ /* FileConfig */ })                // one upload; .files({ /* FilesConfig */ }) for several
  // Or drop all of the above into one call:
  .schema({ body, query, headers, response, throws })
  // ─── Handle it ────────────────────────────────
  .handle((c) => {
    // c.body, c.query, c.headers, c.params, c.file (c.files) — all fully typed
    // c.procedures.<name>    — values contributed by procedures
    // c.auth                 — contributed by AuthenticationPlugin
    return { /* typed by the response schema (not checked at runtime) */ };
  })
  // Chain another method on the SAME path
  .get()
  .query(/* ... */)
  .handle(/* ... */);
```

### Returning & throwing

Inside a handler you have three patterns:

```ts
// 1. Implicit return — typed by `response[200]`; not validated or stripped at runtime
return { id: 1, name: "Ada" };            // -> 200 by default

// 2. Explicit response with status picker
return c.response({ status: 201, data: { /* typed by response[201] */ } });

// 3. Shorthand error throws
throw 404;                                 // -> matched against throws[404] (z.void())
throw c.error({ status: 409, code: "STATE_CONFLICT", data: {...}, message: "..." });
```

> **Responses are types and docs only.** Nothing parses what a handler
> returns against `.response(...)`, and unknown keys are not stripped: return
> a database row with a `passwordHash` and the client receives it. Pick the
> fields you send explicitly.

All successful JSON bodies are wrapped in the envelope:

```json
{ "code": "SUCCESS", "message": "OK", "data": { /* your payload */ } }
```

Errors use the error envelope:

```json
{ "code": "STATE_CONFLICT", "message": "...", "data": { ... }, "issues": [ ... ] }
```

---

## Procedures

Procedures are reusable, typed request-time building blocks. They:

- declare a typed `.config<T>()` supplied at each use site,
- optionally declare `.params(...)` that **merge with the route's params**
  (route params win on collision),
- optionally declare `.throws(...)`, the errors they add to every route they
  run on,
- run inside the request pipeline after validation and before the route
  handler,
- contribute typed values to `c.procedures` on every route that attaches
  them.

### Definition

```ts
// src/procedures/user.ts
import { z } from "pumice.js";
import { server } from "../server.js";
import { repos } from "../db.js";

export const userProcedure = server
  .procedure()
  .config<{ skipOwnershipCheck?: boolean }>()
  .params(z.object({ userId: z.coerce.number().int().positive() }))
  .throws({
    404: { message: "User not found." },
    403: { NOT_YOURS: { message: "This isn't your account." } },
  })
  .handle(async (c) => {
    const user = await repos.users.findUnique({ where: { id: c.params.userId } });
    if (!user) throw c.error({ status: 404 });

    if (!c.config.skipOwnershipCheck && user.id !== c.auth.data.user.id) {
      throw c.error({ status: 403, code: "NOT_YOURS" });
    }

    return { user };     // contributes c.procedures.user
  });
```

### Attach on a route

```ts
// src/routes/users/[userId]/route.ts
server
  .route()
  .procedure(userProcedure({ skipOwnershipCheck: true }), // typed config
             { applyOnMethods: ["get"] })                  // runs on GET only
  .get()
  .handle((c) => c.procedures.user)                        // the user it returned, typed
  .delete()
  .handle(async (c) => {
    // No `c.procedures.user` here: the procedure doesn't run on DELETE.
    // Its params still apply, since they're part of the URL.
    await repos.users.delete({ where: { id: c.params.userId } });
  });
```

Each key of the object a procedure returns becomes a key of `c.procedures`:
`return { user }` gives `c.procedures.user`. Procedures that don't apply for
a given method (via `applyOnMethods`) are typed as absent on `c.procedures`
for that method — no casts, no footguns.

### Type safety across plugin refinements

Procedures inherit the server's default route config for **context
refinements**, so if you configured `authentication.required: true` as a
default, `c.auth.data` is non-undefined inside procedures too. A route that
opts out (`required: false`) still runs its procedures, with `c.auth.data`
possibly `undefined`: a procedure meant for such routes checks it itself.

---

## Middleware

Middleware is scoped by directory. Put a `middleware.ts` (or any `*.mw.ts`)
file in a folder to run logic for every route beneath it. Routing groups
count as scope, so a middleware inside `(auth)/` only applies inside that
group.

### Definition

```ts
// src/routes/(auth)/middleware.ts
import { server } from "../../server.js";

server.middleware()
  .describe("Staff-only guard")
  .throws({ 403: { STAFF_ONLY: { message: "Staff access required." } } })
  .handle(async (c, next) => {
    if (c.auth.data.user.role !== "admin") {
      throw c.error({ status: 403, code: "STAFF_ONLY" });
    }
    return next();
  });
```

Every route in the folder gets the errors a middleware declares, in its
contract and in the manifests, next to those of its procedures and its own.

### Execution order

Per request:

1. Plugin-contributed hooks (e.g. `AuthenticationPlugin` sets `c.auth`).
2. **Middleware chain** — outer-first, Hono-style `(c, next)`.
3. Route validation (params / body / query / headers / files).
4. Procedures.
5. Route handler.
6. Middleware "after" code (anything after `await next()`).

This ordering means middleware can trust plugin-contributed extensions on
`c` — the types are honest.

### Stacking

Multiple middleware files in one directory run **alphabetically**. Multiple
levels stack outer-first:

```
src/routes/
  middleware.ts                    (1st)
  (auth)/
    01-rate-limit.mw.ts            (2nd)
    02-audit-log.mw.ts             (3rd)
    middleware.ts                  (4th)
    users/[id]/
      route.ts                     ← handler
```

---

## Built-in Plugins

### `CorsPlugin`

Wraps Hono's CORS middleware.

```ts
import { CorsPlugin } from "pumice.js";

new ServerBuilder().use(
  new CorsPlugin({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  }),
);
```

### `LoggerPlugin`

Request/response lifecycle logs with duration.

```ts
import { LoggerPlugin } from "pumice.js";

new ServerBuilder().use(new LoggerPlugin(/* options */));
```

Options: `logger` (default `console`), `logRequestStart`, `logResponseEnd`,
and `trustProxy` for the logged `ip=` (same meaning as the rate limiter's).

### `RequestIdPlugin`

Gives every request an ID: `c.requestId`, an `x-request-id` response header,
and `request_id=...` in the log lines. Register it before `LoggerPlugin`.

```ts
import { LoggerPlugin, RequestIdPlugin } from "pumice.js";

new ServerBuilder().use(RequestIdPlugin()).use(new LoggerPlugin());
```

A usable `x-request-id` on the request is kept; `acceptIncoming: false` always
creates a new one. See [docs/plugins/request-id.md](./docs/plugins/request-id.md).

### `AuthenticationPlugin`

Injects an auth state on `c.<field>` (default `c.auth`) and gates routes
whose effective config has `authentication: { required: true }`. The plugin
also contributes a **context refinement rule**: when `required: true` is in
effect, `c.<field>.data` is typed as **non-undefined** inside handlers,
procedures, and middleware.

```ts
import { AuthenticationPlugin, ServerBuilder } from "pumice.js";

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

export const server = new ServerBuilder()
  .use(authPlugin)
  .config({ routes: { authentication: { required: true } } })
  .build();
```

Opt a single route out:

```ts
server
  .route()
  .get()
  .config({ authentication: { required: false } })
  .handle(() => ({ ok: true }));
```

### `RatelimitPlugin`

Pluggable request ratelimiting with four algorithms, configurable
scoping, runtime helpers on `c.ratelimiting`, and full server/route
config layering.

```ts
import { RatelimitPlugin, ServerBuilder } from "pumice.js";

new ServerBuilder()
  .use(RatelimitPlugin())
  .config({ routes: { ratelimit: { limit: 100, timeframe: 60_000 } } })
  .build();
```

The example above gives every route a default of **100 requests per
minute, per IP, per matched route pattern**. Override per route via
`route().config({ ratelimit: ... })`.

#### Algorithms

The `algorithm` field discriminates the rule shape — TypeScript only
shows the relevant fields for the algorithm you pick. `burst`, for
example, only appears on `"token-bucket"`.

| Algorithm | When to use |
|---|---|
| `"fixed-window"` (default) | Cheap, predictable. Some boundary burst. |
| `"sliding-window"` | Smoother than fixed; same memory cost. |
| `"token-bucket"` | Allow controlled bursts (`burst > limit`). |
| `"leaky-bucket"` | Smooth bursty traffic at a steady drain rate. |

```ts
// Fixed window (no algorithm field needed)
{ ratelimit: { limit: 60, timeframe: 60_000 } }

// Token bucket — `burst` only available on this variant
{ ratelimit: {
    algorithm: "token-bucket",
    limit: 60,                // refill rate (tokens per timeframe)
    timeframe: 60_000,
    burst: 120,               // max bucket capacity
  } }
```

#### Scope and `respectParams`

`scope` controls who shares a bucket. `respectParams` controls whether
path params are part of the bucket key.

```ts
// /users/[id]: each user gets their own 10/min budget (default behavior)
.config({ ratelimit: { limit: 10, timeframe: 60_000 } })

// /images/[id]: whole route shares 10/min, regardless of id
.config({ ratelimit: { limit: 10, timeframe: 60_000, respectParams: false } })

// Per-user (auth) limits, falling back to per-IP for anonymous traffic
.config({ ratelimit: {
  limit: 100,
  timeframe: 60_000,
  scope: { by: "user", fallback: "ip" },
} })
```

Available scope parts: `"ip"`, `"user"`, `"route"`, `"global"`. Compose
with an array (`["ip", "route"]`) or hand in a function for fully
custom keys.

#### Dynamic limits

`limit`, `timeframe`, `cost`, and `burst` all accept a function that
receives the request context — useful for tier-based throttling. The
callbacks see what the plugin's type argument says the earlier plugins
added, so pass it the authentication plugin's context:

```ts
import { RatelimitPlugin, ServerBuilder, type InferPluginContext } from "pumice.js";

new ServerBuilder()
  .use(authPlugin)
  .use(RatelimitPlugin<InferPluginContext<typeof authPlugin>>());
```

```ts
.config({ ratelimit: {
  limit: (c) => c.auth.data?.user.tier === "pro" ? 1000 : 100,
  timeframe: 60_000,
} })
```

The default hook order (`-500`) runs **after** `AuthenticationPlugin`
(`-1000`), so dynamic callbacks can safely read `c.auth`.

#### Multiple stacked rules

Stack rules to enforce burst + long-window limits together:

```ts
.config({ ratelimit: { rules: [
  { name: "burst",  limit: 10,   timeframe: 1_000 },     // 10/sec
  { name: "hourly", limit: 1000, timeframe: 3_600_000 }, // 1000/hr
] } })
```

A 429 fires the moment **any** rule is exceeded.

#### Runtime helpers (`c.ratelimiting`)

When the plugin is registered, every handler gets a `c.ratelimiting`
object for explicit control:

```ts
c.ratelimiting.consume(n?)    // increment by N (default 1)
c.ratelimiting.block(ms)      // hard-block this scope for `ms` ms
c.ratelimiting.reset()        // wipe counters and any active block
c.ratelimiting.peek()         // { limit, remaining, resetAt }

// Target a single named rule
c.ratelimiting("burst").reset()
```

The killer pattern is **manual mode** combined with these helpers —
e.g. failed-login throttling:

```ts
server.route().post().config({
  ratelimit: {
    scope: "ip",
    limit: 5,
    timeframe: 60_000,
    manual: true,   // hook checks the bucket but doesn't auto-consume
  },
}).body(z.object({ email: z.string(), password: z.string() }))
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
```

#### Disabling

```ts
.config({ ratelimit: false })                // shorthand
.config({ ratelimit: { rules: [...], disabled: true } }) // drop the whole stack
.config({ ratelimit: { ..., disabled: true } })          // drop a single rule
```

#### Custom store

The default `InMemoryRatelimitStore` works for single-instance servers.
For distributed deployments, supply your own `RatelimitStore`:

```ts
import { RatelimitPlugin, type RatelimitStore } from "pumice.js";

const redisStore: RatelimitStore = {
  async get(key) { /* HGETALL */ },
  async set(key, record) { /* HSET + EXPIRE */ },
  async delete(key) { /* DEL */ },
};

new ServerBuilder().use(RatelimitPlugin({ store: redisStore }));
```

#### Plugin options

```ts
RatelimitPlugin({
  store,                  // default: InMemoryRatelimitStore
  defaultAlgorithm,       // default: "fixed-window"
  trustProxy,             // default: false — key on the socket address, ignore X-Forwarded-For
  clientIp,               // custom resolver, replaces the socket / trustProxy logic
  userId,                 // default: c.auth?.data?.user?.id
  hookOrder,              // default: -500 (after AuthenticationPlugin)
  headers,                // "standard" | "legacy" | "both" | false; default: "standard"
  onLimitReached,         // override the 429 response body
});
```

The `"ip"` scope part uses the connection's address and ignores
`X-Forwarded-For`, which any client can write. Behind reverse proxies you
run, set `trustProxy` to their number (usually `1`): the client is then the
entry that many hops from the right of `X-Forwarded-For`, and anything a
client prepended is ignored. Requests without a known address (for example
`server.fetch()` without Node bindings) share one bucket.

### `IdempotencyPlugin`

Lets a client retry a write without it happening twice: requests with the same
`Idempotency-Key` header run once, and repeats get the first response back.

```ts
import { IdempotencyPlugin } from "pumice.js";

new ServerBuilder().use(IdempotencyPlugin());

server.route().post().config({ idempotency: { required: true } }).handle(...);
```

Routes opt in with `idempotency: true` or `{ required: true }`. Only responses
below 400 are remembered, for 24 hours by default (`ttl`). The default store is
in memory, for a single process; pass `store` when you run several. See
[docs/plugins/idempotency.md](./docs/plugins/idempotency.md).

### `ClientGenerationPlugin`

Serves a filtered JSON manifest of every route at `GET /@client` (path
configurable) for codegen tooling. Schemas are emitted as JSON Schema: request
parts as a client sends them (a `.default()` field is optional), responses and
throws as the server sends them.

```ts
import { ClientGenerationPlugin } from "pumice.js";

new ServerBuilder().use(
  ClientGenerationPlugin({
    path: "/@client",
    authenticator: async (c) => ({ allow: c.req.header("x-internal") === "..." }),
  }),
);
```

Hide individual routes with route config:

```ts
server.route().get().config({ exposeClient: false }).handle(() => ({ /* ... */ }));
```

### `DocsPlugin`

Adds documentation metadata — a tag registry with colors, a
customizable nested group tree (with path / method / tag match rules), and
per-route `summary` / `description` / `deprecated` / `hidden` / `examples`.
Serves the resulting JSON at `GET /@docs` (path configurable) for the
companion `pumice-docs` generator.

```ts
import { DocsPlugin } from "pumice.js";

new ServerBuilder().use(
  DocsPlugin({
    tags: [
      { name: "auth", label: "Authentication", color: "#22c55e" },
      { name: "internal", label: "Internal", color: "#64748b" },
    ],
    groups: [
      { name: "API",  label: "Public API" },
      { name: "Auth", parent: "API", match: { pathPrefix: "/auth" } },
      { name: "Ops",  match: { tag: "internal" } },
    ],
  }),
);

server.route()
  .config({ docs: { tags: ["auth"], summary: "Sign in" } })
  .post().handle(...);
```

See [docs/plugins/docs.md](./docs/plugins/docs.md) for the full reference
(tag/group matching precedence, nested groups, examples, the manifest
shape, and `pumice-docs` integration).

---

## Custom Plugins

Plugins can contribute context extensions, route config extensions, and
context refinement rules — all typed and propagated through the server.

```ts
import type { ServerPlugin } from "pumice.js";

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

// After server.use(StartTimePlugin), c.startedAt: number is available on every route
```

---

## Streaming

Declare events instead of a response, and yield them:

```ts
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
```

They go out as server-sent events. An error before the first one is an ordinary
error response, a later one is the stream's last event, and `c.signal` aborts
when the client leaves. See [Streaming](./docs/concepts/streaming.md).

---

## File Uploads

Declare single or multiple uploads with typed, validated access:

```ts
server
  .route()
  .post()
  .file({ fieldName: "avatar", maxSize: 2 * 1024 * 1024, allowedTypes: ["image/png", "image/jpeg"] })
  .handle((c) => {
    // c.file: { name, size, type, buffer, ... }
    return { filename: c.file.name };
  });

server
  .route()
  .post()
  .files({ fieldName: "attachments", maxCount: 5 })
  .handle((c) => c.files.map((f) => f.name));
```

`allowedTypes` compares the MIME type and file name the client sent; it
doesn't look at the bytes. Upload routes accept a body up to their declared
`maxSize` / `totalMaxSize` (see `bodyLimit` below).

---

## Server Config

Set global defaults for every route via `.config({ routes })`. Values merge
deeply with per-route `.config(...)` calls, with the route winning.

```ts
new ServerBuilder()
  .config({
    routes: {
      authentication: { required: true },
      bodyLimit: 512 * 1024, // bytes; default 1 MiB
      // ...any RouteConfigExtensions contributed by plugins
    },
  })
  .build();
```

`bodyLimit` is the framework's own key. Every route rejects a larger body
with 413 `PAYLOAD_TOO_LARGE` before parsing it, checked on `Content-Length`
and on the bytes as they stream in. A route with `.file()` / `.files()`
defaults to its declared size limit plus 64 KiB when that is more than
1 MiB; `bodyLimit: false` turns the check off for a route that reads
`c.req.raw.body` itself.

Defaults are what procedures and middleware use for their **context
refinement** typing, so choose them to match your app's baseline.

---

## Models

Declare the schemas your API is about once, before routes load. The client
and docs manifests then carry each model's JSON Schema once, under `models`,
and route schemas point at it; routes stay as they are.

```ts
new ServerBuilder()
  .models([
    { name: "User", schema: UserSchema, description: "Someone with an account." },
    { name: "Board", schema: BoardSchema },
  ])
  .build();

server.route().get().response(z.array(UserSchema)).handle(/* ... */);
// -> { "type": "array", "items": { "$ref": "#/models/User" } }

server.route().get().response(UserSchema.extend({ isMe: z.boolean() })).handle(/* ... */);
// -> { "allOf": [{ "$ref": "#/models/User" }, { "type": "object", "properties": { "isMe": … } }] }
```

A model is recognised by its schema objects: the declared instance (or a
`.describe()`, `.brand()` of it) is a ref, an object that adds properties to
it is `allOf`, and anything else (a `.pick()` subset, `.partial()`) stays
written out in full. See [docs/concepts/models.md](./docs/concepts/models.md).

---

## Response Envelopes (low-level)

The framework-level JSON envelope is available as utilities for cases where
you want to emit responses outside the route builder (e.g. custom plugin
endpoints):

```ts
import { createApiJsonSuccessResponse, createApiJsonErrorResponse } from "pumice.js";

return createApiJsonSuccessResponse({ ok: true }, { status: 200 });
return createApiJsonErrorResponse(403, { code: "FORBIDDEN", message: "..." });
```

---

## API Exports

### Values

- `Server`, `ServerBuilder`
- `CorsPlugin`, `LoggerPlugin`, `AuthenticationPlugin`, `ClientGenerationPlugin`, `RatelimitPlugin`, `InMemoryRatelimitStore`, `RequestIdPlugin`, `IdempotencyPlugin`, `InMemoryIdempotencyStore`, `DocsPlugin`
- `z` (re-export from Zod)
- `ApiError` (what `c.error(...)` returns; for `instanceof` checks)
- `buildApiJsonSuccessBody`, `createApiJsonErrorResponse`, `createApiJsonSuccessResponse`
- `CLIENT_MANIFEST_METHOD_ORDER`

### Types

- **Server**: `ServerConstructOptions`, `ServerConfig`, `ServerListenOptions`, `TrustProxy`, `ModelDefinition`
- **Plugins**: `ServerPlugin`, `ServerPluginContext`, `InferPluginContext`, `ContextRefinementRule`, `RouteBeforeValidationHook`, `RouteAroundHook`, `AuthState`, `Authenticator`
- **Errors**: `ApiErrorIssue`
- **Route builder**: `RouteBuilderMethodStage`, `RouteBuilderMethodSelectionStage`, `RouteDefinition`, `RouteMethod`, `RouteConfig`, `RouteSchema`, `RouteResponseSchema`, `RouteStreamSchema`, `RouteStreamEvent`, `RouteThrowsSchema`, `RouteAuthenticationConfig`
- **Procedures**: `ProcedureBuilderStage`, `RouteProcedureDefinition`, `RouteProcedureFactory`, `RouteProcedureHandler`, `RouteProcedureHandlerContext`, `AppliedRouteProcedure`, `RouteProcedureApplyOptions`, `ProcedureParamsSchema`, `ProcedureContributions`, `InferProcedureParamsValue`, `InferAppliedProcedureContributions`, `InferMergedParamsValue`
- **Middleware**: `MiddlewareBuilderStage`, `MiddlewareHandler`, `MiddlewareHandlerContext`, `MiddlewareNext`, `MiddlewareDefinition`
- **Files**: `FileConfig`, `FilesConfig`, `UploadedFile`, `AllowedFileType`
- **Client manifest**: `ClientManifest`, `ClientManifestFramework`, `ClientManifestMeta`, `ClientManifestMethod`, `ClientManifestRoute`, `ClientManifestRoutesByPath`, `ClientManifestSchema`, `ClientManifestJsonSchema`, `ClientManifestResponse`, `ClientManifestStream`, `ClientManifestThrowEntry`, `ClientManifestFile`, `ClientManifestFiles`, `RouteManifestSource`, `ClientGenerationPluginOptions`, `ClientGenerationRouteConfigExtension`, `ClientManifestGenerationAccess`
- **JSON envelope**: `ApiJsonSuccessBody`, `ApiJsonErrorBody`
- **Plugin options**: `AuthenticationPluginOptions`, `CorsPluginOptions`, `LoggerPluginOptions`, `RatelimitPluginOptions`, `RequestIdPluginOptions`, `IdempotencyPluginOptions`, `DocsPluginOptions`
- **Docs**: `DocsTagDefinition`, `DocsGroupDefinition`, `DocsGroupMatch`, `DocsRouteMetadata`, `DocsRouteExample`, `DocsRouteConfigExtension`, `DocsUnknownReferenceStrategy`, `DocsManifestTag`, `DocsManifestRoute`, `DocsManifestGroup`, `DocsManifest`, `DocsManifestAccess`
- **Ratelimit**: `RatelimitRule`, `RatelimitFixedWindowRule`, `RatelimitSlidingWindowRule`, `RatelimitTokenBucketRule`, `RatelimitLeakyBucketRule`, `RouteRatelimitConfig`, `RatelimitRouteConfigExtension`, `RatelimitScopePart`, `RatelimitScopeExpression`, `RatelimitDynamicNumber`, `RatelimitState`, `RatelimitConsumeResult`, `RatelimitingHelpers`, `RatelimitingRuleHelpers`, `RatelimitStore`, `RatelimitStateRecord`, `RatelimitLimitReachedInfo`, `RatelimitContext`
- **Idempotency**: `RouteIdempotencyConfig`, `IdempotencyRouteConfigExtension`, `IdempotencyStore`, `IdempotencyRecord`, `IdempotencyStoredResponse`

---

## Repository

- GitHub: [pumicejs/pumice.js](https://github.com/pumicejs/pumice.js)
- Issues: [pumicejs/pumice.js/issues](https://github.com/pumicejs/pumice.js/issues)

## Contributing

How the code is organized, tested and released: [docs/development/](docs/development/README.md).
Agents start at [AGENTS.md](AGENTS.md).

## License

ISC — see [LICENSE](LICENSE).
