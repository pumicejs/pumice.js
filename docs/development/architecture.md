# Architecture

## The pieces

| Where | What |
| --- | --- |
| `src/index.ts` | The public API: every export users may rely on. Nothing else is public. |
| `src/structures/server.ts` | `Server`: owns the Hono app, the plugins and the `RouteManager`; `load()`, `fetch()`, `listen()`, `close()`, and the `route()` / `procedure()` / `middleware()` entry points. |
| `src/builders/` | The fluent builders: `ServerBuilder`, the route chain (`route.ts`, mostly types), procedures, middleware. They collect a definition and hand it to the manager. |
| `src/managers/` | `routes.ts`: the `RouteManager` (`server.routes`), which imports the discovered files, registers each route (path, middlewares, `throws`, manifest entry) and owns the declared models, so every route schema is serialized against them. `discovery.ts`: which files are routes and middlewares, their import order, and the middlewares above a route. `pipeline.ts`: the per-request pipeline of one route, and how anything it throws becomes a response. |
| `src/schema/` | `request.ts`: request validation (body or multipart, query, headers, params). `coercion.ts`: query, path and form strings turned into the numbers and booleans a schema wants. `multipart.ts`: reading uploads and checking their limits. `parse.ts`: parsing with a route's schema, in zod's faster sync mode when nothing in the schema can be async. `throws.ts`: the `throws` contract of a route, merged from its procedures' and its own, and the check of a thrown error against it. `guards.ts`: the duck-typed shape checks shared by runtime and manifest. `models.ts`: the model registry and how a schema is recognised as a model. `json-schema.ts`: Zod → JSON Schema for the manifests, with models as refs. |
| `src/http/` | The JSON envelope (`json-envelope.ts`), the body limit (`body-limit.ts`), event streams (`event-stream.ts`: running a `.stream()` handler, its pings and errors, and the open streams `close()` ends) and the request ID on the context and in log lines (`request-id.ts`). |
| `src/client-manifest.ts` | Turns registered routes and the declared models into the client manifest, and the types both manifests share. |
| `src/config/routes.ts` | `mergeRouteConfig`: server defaults < route < method; `createRouteSettings`: a route's config and body limit under the current defaults, shared by the pipeline and the manifest. |
| `src/errors/api.ts` | `ApiError`, status texts, and `normalizeThrown`: anything thrown as a status, code and message. |
| `src/parser.ts` | File path → URL path, the default `basePath`, and the path-segment helpers discovery shares. |
| `src/plugins/` | Every optional feature: authentication, rate limiting, idempotency, request IDs, CORS, logging, client generation, docs. |
| `src/types/` | Types only (`import type` from here), plus one tiny runtime helper in `authentication.ts`. |
| `src/utils/` | Generic helpers with no framework knowledge: `types.ts` (type-level), `log.ts` (the one console writer: `logInfo`, `logWarn`, `logError`), `memoize.ts` (a result worked out once per object), `call-site.ts` (files on the call stack), `client-ip.ts` (socket address and `trustProxy`). |

## A request, start to finish

1. **Hono app-level middleware** that plugins installed with `app.use("*")`: the request ID, CORS,
   the logger.
2. **The route's handler** (one per method and path, built by `createRouteHandler` in
   `managers/pipeline.ts`):
   1. The effective config: `mergeRouteConfig(server defaults, route + method config)`, merged
      once and again only after `server.config()` changed the defaults, so every request of the
      route sees the same object. The manifest states the same one (`createRouteSettings`).
   2. **Hooks** (`beforeValidationHooks`), sorted by `order`: authentication (-1000) sets
      `c.auth` and may answer 401; rate limiting (-500) may answer 429.
   3. **The body limit** (`http/body-limit.ts`): 413 before anything reads the body, by its
      `Content-Length` or, without one, by counting. Nothing on this path reads `request.body`
      unless it has to: on Node that builds a full `Request`, about a quarter of a small GET.
   4. **Directory middlewares**, outermost first, each with its own memoized `next()`.
   5. **Around hooks** (`aroundHooks`), each wrapping the rest of this list and given a memoized
      `next()` too: idempotency answers a repeated request here.
   6. **Validation** (`schema/request.ts`): body or multipart, query, headers, params; 400 with
      every issue at once. What a schema needs worked out (which strings to coerce, whether it
      can be async) is worked out on its first use and kept.
   7. **Procedures**, in attachment order, filling `c.procedures`.
   8. **The handler.** A plain value or `c.response(...)` becomes the success envelope, sent
      through Hono's `c.json` so headers set with `c.header()` go with it (a 204, 205 or 304
      without a body); a `Response` passes through. On a `.stream()` route `respondWithEvents`
      waits for the first event, then sends the rest as they come; a late error becomes the
      `@error` event with the body the error responder makes for it.
3. **Errors.** Each stage catches its own, so the route's handler always resolves to a response,
   and the log line names the stage: `[HookError]`, `[MiddlewareError]`, `[SchemaError]` (a
   schema's own code threw, in a `.transform()` or `.refine()`), `[ProcedureError]`,
   `[RouteError]`. A thrown or returned `c.error(...)` is the same thing. The error responder
   (`createErrorResponder` in `managers/pipeline.ts`):
   - a 5xx or a plain `Error`: logged with its stack, answered with a generic 500 that names the
     stage;
   - a 4xx: checked against the `throws` of the route, its procedures and its middlewares, merged
     once at registration (`mergeThrows`; `checkThrownError` in `schema/throws.ts`), and sent as
     the error envelope. One the contract doesn't list is sent without its data and warned about
     once per route (`[UndeclaredError]`);
   - a 4xx whose data or issues break its declaration, and a status that is neither 4xx nor 5xx:
     the server's mistake, logged with what was wrong (`violation`, zod's `issues`) and answered
     like a 5xx.

Whichever stage made the response, it leaves through Hono's `c.res` setter, which adds the
headers set on `c.res` along the way: the rate limiter's are on a 400, a 429 or a thrown error
too.

Unknown paths get the 404 envelope from `app.notFound`. Plugin endpoints (`/@client`, `/@docs`)
are plain Hono routes and don't pass through steps 2.1–2.8; what they throw reaches
`app.onError`, which logs it as `[UnhandledError]` and answers with the 500 envelope (a Hono
`HTTPException` keeps its own response).

## Discovery

`load()` (and so `listen()`) applies the plugins once, then `RouteManager.registerDiscovered()`:

- walks `<rootDir>/<basePath>` (default `<cwd>/src/routes`; all of `rootDir` when `basePath` is
  empty) and keeps supported source files (`.ts`, `.js`, `.mts`, …), but not `.d.ts`,
  `*.test.*` or `*.spec.*`. A missing `basePath` folder means no routes yet; a missing `rootDir`
  throws;
- imports middleware files first (`middleware.ts`, `*.mw.ts`), then route files, each sorted so
  static segments come before dynamic ones at the same depth;
- while a file's top level runs, `server.route()` / `server.middleware()` register against the
  file that calls them: the innermost discovered file on the call stack
  (`utils/call-site.ts`), falling back to the file being imported. That keeps a route file that
  imports another from stealing its routes.

The URL comes from the path under `basePath` (`parser.ts`): `[id]` → `:id`, `(group)` dropped,
`route` / `index` dropped. A middleware applies to its directory and everything below it.

## Plugins

A plugin is `{ id?, unique?, apply({ server, app }) }`, typed `ServerPlugin<Context, Config,
Rules>` so `server.use()` can widen the context (`c.auth`), the route config (`authentication`)
and the context refinements (`c.auth.data` non-optional when `required: true`). In `apply` a
plugin may:

- install Hono middleware or routes on `app` (CORS, logger, `/@client`, `/@docs`);
- wrap `server.routes.addFromCurrentFile` to add a hook to every route (authentication, rate
  limiting, idempotency). This is the seam today; a proper hook registry is on the roadmap.

Plugins are applied in registration order, once, before discovery. `server.use()` after `load()`
has started throws: that plugin would never be applied.

## Models and the manifests

A route's schemas are serialized once, when the route registers (`RouteManager.add()`), against
the `ModelRegistry` the manager owns; that is why models must be declared before routes load. The
registry gives zod a metadata registry that adds `id: <name>` to each declared schema, so zod
writes every use of it as a `$defs` ref, and an `override` that rewrites an object sharing a
model's property schemas into a ref or an `allOf` extension. `json-schema.ts` then lifts the
model definitions out of each schema (`#/$defs/User` → `#/models/User`).

Responses and throws are serialized in zod's output mode, request parts (body, query, headers,
params) in input mode. The model bodies are output mode, serialized the same way, once, when the
first route registers (or on the first `getClientManifest()` without routes). Request parts are
given a subset of the registry (`ModelRegistry.subset()`): the models whose input-mode JSON is
their body, found by `manifestModels()` by dropping the ones that differ until none does, since a
model written in full can change the JSON of one that contains it. The others are as if
undeclared there. Each plugin prunes `models` to the routes it serves (`referencedModels()`),
which keeps the registry in the core: both manifests need it, and the core never imports a
plugin.

## Import boundaries

- **The core never imports a plugin.** Everything outside `src/plugins/` and `src/index.ts`;
  enforced by ESLint (`no-restricted-imports`). A plugin needs a seam in the core instead. A
  type-level seam can be an interface the plugin fills by module augmentation:
  `WriteOnlyRouteConfigKeys` in `src/types/config.ts` lists the config keys a GET or OPTIONS
  method's `.config()` refuses, and the idempotency plugin adds `idempotency` to it.
- **`src/types/` holds types.** Import them with `import type`.
- **`src/utils/` knows nothing about routes, plugins or servers.** If a helper needs to, it
  belongs next to its caller.
- **Only `src/index.ts` defines the public API.** A new export is a decision: add it there, to
  the README's export list, and say so in the PR.
