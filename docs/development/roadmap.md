# Roadmap

The menu of what to build next, and what's known to be missing. Each entry says what the next
step is, why it waits, and what should trigger it (the `docs-roadmap-notes` skill). References
like "REVIEW §1.6" point to the review of 2026-11-09 (`REVIEW.md` in the folder that holds the
three repositories, outside any of them). Every known bug has an `it.fails` test named with its reference; fixing it turns
that test red, which is the signal to make it an ordinary `it`.

A PR that builds an entry moves it to "Done"; one that finds something new adds it here.

## Done

- 2026-11-09, `chore/foundations`: tests (Vitest, fixture apps), ESLint, Prettier, CI on Node 22
  and 24, tag-based releases with trusted publishing, Dependabot, secret scan; `load()` and
  `fetch()`; one source for the type helpers, schema guards and the error path; hono 4.13.14 and
  @hono/node-server 2.1.5 (REVIEW §2.6); `zod` and `hono` as peer dependencies; LICENSE;
  contract fixtures. Fixed: a middleware that awaits `next()` without returning ran the handler
  twice (§1.1); a route file imported by another registered under the importer's path (§1.2);
  the rate limiter and logger trusted `X-Forwarded-For` (§2.1, now socket address plus
  `trustProxy`); no body size limit (§2.2, now `bodyLimit`, default 1 MiB).
- 2026-11-09: released as **0.1.0** from CI, with provenance, through trusted publishing. The
  stale `claude/priceless-mccarthy-ed0bd6` branch is deleted.
- 2026-11-09: the playbook's `api-*` skills corrected (filstawski/playbook#2: `.query()` for the
  search example, a gated client manifest, procedures' statuses in `.throws()`) and updated here.
- 2026-11-12, `refactor/typed-manifest-schemas`: the manifest's schema fields are typed
  (`ClientManifestSchema`, `ClientManifestJsonSchema`, `ClientManifestResponse`,
  `ClientManifestThrowEntry`, `ClientManifestFile(s)`; P§0.1 in `REVIEW-practices.md`), and the
  serializers are checked against them. Additive; the fixtures didn't change. Next, in client
  and docs: `import type` them from a dev dependency instead of the hand-written copies (their
  roadmaps).
- 2026-11-12, models: `ModelDefinition`, `server.models()` / `ServerBuilder.models()` /
  `new Server({ models })`; recognition by schema identity (refs, `allOf` extensions, the
  override rule, model bodies in full); `models` in `/@client` v4 and `/@docs` v2, pruned per
  manifest; the contract app and fixtures (`docs/concepts/models.md`). Breaking for consumers,
  so with 0.2.0; client and docs follow in their own PRs.
- 2026-11-12, `build/zod-4-5`: zod's peer floor is 4.5 (Filip's choice over a CI job on the
  old floor). zod moves a root schema with an `id` into `$defs` itself from 4.5, so the
  serializer's `z.lazy()` root and the dropped `id` for older zod are gone: one path, the one CI
  tests. `test/models.test.ts` passes on 4.5.0 and 4.6.7; the contract fixtures stay pinned to
  the lockfile's version. Breaking for apps on zod 4.3 or 4.4, so with 0.2.0.
- 2026-11-12, `fix/request-schemas-input-mode`: the manifests describe request parts (body,
  query, headers, params) in zod's input mode, responses and throws in output mode (REVIEW
  §1.10). A request part points at a model only where the model's input-mode JSON is its body;
  a plain `z.object()` never is, so it is written in full there. Still `/@client` 4 and `/@docs`
  2, since neither was released: one breaking release with models. Next, in client: drop the
  `default` workaround for v4 manifests (its REVIEW §6.3).
- 2026-12-25, `feat/typed-errors`: procedures declare `.throws()` (REVIEW §1.6), added to every
  route they run on, in the contract and in both manifests (the throws half of §1.11), and
  `c.error` in a procedure is typed (P§1.1). Codes of one status add up; a contradiction stops
  the server from loading. An undeclared 4xx keeps its status and code, loses its data and is
  logged once per route instead of becoming a 500. Additive, so still `/@client` 4 and `/@docs`
  2; the client turns the declared errors into types (`.safe()`, `.on()`). Still open: a declared
  error with bad data answers a 500 that isn't logged and carries zod's issues (P§2.5), and the
  playbook's `api-route-procedures` skill still says that procedures can't declare throws: change
  it there once this is released, then update it here. Tests: `throws.test.ts`.
- 2026-12-25, `feat/middleware-throws`: middleware declares `.throws()` too, added to every route
  in its folder and below, and gets a typed `c.error`. Merged outermost first, before the
  procedures and the route, so the route's message wins. A `Response` a middleware returns stays
  unchecked, like a handler's; a returned `c.error(...)` (untyped code only) stops the request
  instead of letting it through. No new field in the manifests, so nothing to do in client and
  docs. Tests: `throws.test.ts`.
- 2026-12-25, `feat/request-ids-idempotency`: `RequestIdPlugin` and `IdempotencyPlugin`. Hooks can
  also wrap the inner pipeline (`aroundHooks`), added the way the other hooks are. Additive: route
  config carries `idempotency`, which the client turns into an `idempotencyKey` option, so still
  `/@client` 4 and `/@docs` 2. Tests: `request-id.test.ts`, `idempotency.test.ts`.
- 2026-12-25, `feat/typed-streams`: `.stream({ event: schema })` sends typed server-sent events
  from an async generator (`docs/concepts/streaming.md`), with `c.signal`, errors before and after
  the first event, pings, and `close()` ending open streams. Additive: `schema.stream` in both
  manifests, so still `/@client` 4 and `/@docs` 2. Next, in client: read the stream as typed
  events, with a `signal` option; in docs: the events on the route page, in OpenAPI and in the
  samples. Tests: `streams.test.ts`.
- 2026-12-27, `fix/stream-async-context`: a `.stream()` handler keeps the request's
  `AsyncLocalStorage` after its first `yield`, in its `finally` and in the log line of a late
  error. The connection pulls the events from outside the request, where the stores are empty.
  Tests: `streams.test.ts`.
- 2026-12-28, `fix/idempotency-body-copies`: `IdempotencyPlugin` compares an upload without copying
  it; before, a 16 MiB one took 50 MB more. The fingerprints are the same as before, so a key
  stored by an older version still matches. A body that is nothing but boundaries is hashed
  faster than before too. Tests: `idempotency.test.ts`.
- 2026-11-16, `feat/server-close`: `server.close()` (Filip: "add a close"; a method on the
  server, so `listen()` stays free to resolve to its address) and REVIEW §1.4 fixed. `listen()` resolves
  once the port is bound, to its `AddressInfo` (`port: 0` works), rejects on a bind error instead
  of crashing the process, takes a `hostname`, and refuses a second listener while one is open
  (it used to bind another, so this is a behaviour change for the next minor). `close()` refuses
  new connections, lets the answers under way finish with `Connection: close`, ends each
  keep-alive connection as its answer goes out (Node would hold it for its 5 s keep-alive
  timeout), and resolves when the last one has ended. Tests: `lifecycle.test.ts`, on a real port.
- 2026-12-27, `perf/request-pipeline`: less work per request, with nothing new in the API.
  - The conversion to JSON Schema that finds out which query and path strings to coerce runs once
    per schema.
  - The body limit goes by the method and `Content-Length` where it can, so the Node adapter
    doesn't build a full `Request`. That also keeps a connection open after a 413 by
    `Content-Length`; it was closed with the next request unanswered.
  - The route config is merged once (P§2.10), and `c.headers` is built when it's first read.
  - A schema that can't be async is parsed in zod's sync mode (`schema/parse.ts`). A `.refine()`
    or `.transform()` anywhere in it rules that out, since its function may return a promise.

  Requests per second on one core (M4, Node 25, handlers without I/O), before and after: a plain
  GET 45k → 78k, path params 35k → 76k, a query 21k → 66k, a JSON body 28k → 58k, a thrown 404
  30k → 52k, everything together (authentication, a rate limit, a middleware, a procedure, params
  and a query) 17k → 48k.

  Still open from P§2.10: the manifest merges the config by itself, so it disagrees with the
  routes when `server.config()` runs after `load()`. Tests: `units.test.ts`, `limits.test.ts`,
  `validation.test.ts`.

## Bugs

### Discovery imports files outside the routes folder (REVIEW §1.3) — high

`walkFiles` walks all of `rootDir` and `isRouteFile` matches `routes` anywhere in the absolute
path, so a project under `…/routes/…` imports every source file, and `*.test.ts` / `*.spec.ts`
next to routes are imported too. The next step: walk only `join(rootDir, basePath)`, match
relative to it, skip `.d.ts`, `*.test.*` and `*.spec.*`. **Trigger:** next discovery change, or
the first app that hits it. Tests: `discovery.test.ts`.

### Query strings: repeated keys and output-mode coercion (REVIEW §1.5) — medium

Collect repeated keys into arrays when the schema expects one; derive coercion from
`toJSONSchema(schema, { io: "input" })`, computed once at registration instead of per request.
Needs the same array encoding agreed with the client (`client` REVIEW §6.1). **Trigger:** with
the client's query serializer fix. Tests: `validation.test.ts`.

### Hook errors skip the JSON envelope (REVIEW §1.7) — medium

Wrap the hook loop like the handler (`respondToThrown`, a "hook" stage) and set `app.onError`
once in `Server`. Small. **Trigger:** next pipeline change. Test: `plugins.test.ts`.

### Rate-limit headers are lost on most responses (REVIEW §1.8) — medium

Collect the headers on the context and apply them in one place to whatever response leaves the
pipeline. **Trigger:** with §1.7 (same place). Test: `ratelimit.test.ts`.

### The manifest leaves out procedure params (REVIEW §1.11) — medium

Serialize the merged params schema, as `mergeThrows` does for the errors. Contract change.
**Trigger:** the first client that needs a param only a procedure declares. Test:
`contract.test.ts`.

### Smaller ones (REVIEW §1.12) — low

- A chunked body over the limit gets its 413, but when it's large the connection is closed after
  it with the next request unanswered: Hono's `bodyLimit` stops reading and keeps the stream
  locked, so the adapter can't take in the rest (test: `limits.test.ts`).
- An empty body on a route with an optional body schema is "Malformed JSON" (test:
  `validation.test.ts`).
- `use()` after `load()` is accepted and never applied (test: `discovery.test.ts`).
- A chain that selects a method and never calls `.handle()` registers nothing, silently: warn
  at load.
- Headers are validated by their lower-case names; documented in the tests, not yet in the
  user docs.
- `routeLevelConfig` in the manifest is the first registered method's config, not the
  route-level one (seen in `fixtures/contract/client-manifest.json`, `/admin/jobs`).
- `runProcedure` swaps `context.config` around an `await`; unverified whether nested procedures
  can observe the wrong one.

**Trigger:** opportunistically, each with its test.

## Security

### Rest of the rate limiter's weaknesses (REVIEW §2.1) — medium

Done: the address. Open: the default key includes params (`/users/1`, `/users/2` get separate
buckets); the in-memory store grows with every distinct key; `get` → `set` isn't atomic, and the
`RatelimitStore` interface has nothing a Redis store could do atomically. Next: an
`increment`-style store method, a size cap for the memory store, and `respectParams: false` as
the default (a behaviour change, so with a minor bump). **Trigger:** the first multi-instance
deployment, or the next minor.

### JSON accepted whatever the Content-Type (REVIEW §2.3) — medium

Require `application/json` / `+json` for JSON bodies; 415 otherwise. Breaks clients that send no
content type, so with a minor bump. **Trigger:** the first app whose authenticator reads a
cookie. Test: `validation.test.ts`.

### `/@client` and `/@docs` open by default (REVIEW §2.4) — medium

Off in production unless an authenticator is given; drop `routeFile` and
`beforeValidationHooksCount`. Needs both CLIs to send a header first (client and docs REVIEW
§6.3, §5.2). With models it also lists every model its routes use, internal ones included: no
more than the inline copies said, but easier to read. **Trigger:** once the CLIs ship
`--header`. Test: `contract.test.ts`.

### Uploads trust the client's type (REVIEW §2.5) — medium

Sniff magic bytes for the declared types. Adds a dependency or a small table, so it's a choice.
**Trigger:** the first app that stores uploads it serves back. Test: `files.test.ts`.

### Plugins hook in by monkeypatching (REVIEW §2.7) — low

A hook registry in `RouteManager` that `server.routes.add()` also honours. **Trigger:** the next
plugin that needs a hook. (`IdempotencyPlugin` was one, and used the existing seam to keep that
change small: a third plugin now wraps `addFromCurrentFile`.)

### A shared idempotency store — medium

`IdempotencyPlugin` ships an in-memory store, which covers one process, and an interface for the
rest. Next: a Redis store, tested against a real Redis. It waits because the Redis client is a
dependency choice. The in-memory store also has no size cap, like the rate limiter's (§2.1).
**Trigger:** the first deployment with several processes.

## API and internals

- **Resuming a stream**: event IDs and `Last-Event-ID`, so a client that reconnects gets what it
  missed. Waits because the app has to keep the events somewhere, which is its own design.
  **Trigger:** the first stream whose events can't be fetched again another way.
- **A log line when a stream ends** (duration, how it ended): `LoggerPlugin` logs its start only.
  **Trigger:** the first app that runs streams in production.
- **Bun as a supported runtime.** Apps run on it, but no doc promises it and CI doesn't try it.
  `bun --bun node_modules/vitest/vitest.mjs run` passes on Bun 1.3.14, except for two tests:
  - "ends the handler when the client leaves" fails. Bun's `node:http` says nothing when a client
    leaves after its request was read. Bun reports it fixed in 1.4.0 (oven-sh/bun#14697); not
    tried here yet.
  - the large chunked body (see "Smaller ones") is an `it.fails` that passes there.

  `listen()` stays on `node:http` on Bun too. `Bun.serve` does hear a client leave, but it never
  waits for one that reads slowly: of 3000 events of 64 KB it took all 3000 for a client that read
  nothing, where `node:http` stopped at 9, so one stuck client could fill the memory. Leaning:
  support Bun from 1.4 on, with a CI job that runs the suite on it. The version and the job are
  Filip's choice.

- **A typed request context** instead of `context as unknown as { … }` casts (45 of them):
  one object the pipeline builds and handlers receive. Large, touches every builder type.
  **Trigger:** before 1.0, or the next time the pipeline types are reworked.
- **Quiet by default** (REVIEW §3): a `logger` option on `Server`; `utils/log.ts` is the single
  seam already. **Trigger:** with the next `Server` option.
- **Intentional 5xx** (REVIEW §3): a thrown 503 with `Retry-After` should be possible;
  `c.response({ status: 503 })` sends `"code": "SUCCESS"`. **Trigger:** first app that needs a
  maintenance response.
- **A `hint` in the error envelope** (playbook `guidelines/apis/design.md`): additive.
  **Trigger:** with the next envelope change.
- **The docs plugin** drops routes whose `docs.group` isn't declared, and reports unknown tags
  and groups on every request instead of once at load (REVIEW §3). Test: `contract.test.ts`.
  **Trigger:** next docs plugin change.
- **`sideEffects: false`** in package.json, once checked that no module has import-time effects.
- **Models, what's deliberately not there yet** (`docs/concepts/models.md`):
  - *Docs-only metadata* (label, group, order, hidden, examples): a `DocsPlugin` registry keyed
    by model name, with `onUnknownModel`, like tags. Waits because no docs site needs it yet.
    **Trigger:** the first docs site that wants model pages grouped or ordered. Declarations
    don't change.
  - *Subsets as such*: a `.pick()` / `.omit()` / `.partial()` of a model stays inline unless it
    is declared itself; "a User with only id and avatar" would need an annotation that says
    which fields. **Trigger:** a docs page that would read better that way.
  - *An explicit `extendModel(base, shape)`*, as an override of the recognition, only if plain
    `.extend()` turns out ambiguous in an app. **Trigger:** the first wrong `allOf` base seen in
    a real manifest. Plain `.extend()` keeps working.
  - *Generic models* (`Paginated<T>`): out of scope; a wrapper stays inline per route, with refs
    inside it.
  - *Input-mode bodies*: a model whose input-mode JSON differs from its body (every plain
    `z.object()`, anything with a `.default()` or a transform) is written in full in request
    parts. A second body per model for what clients send (say `models` and `inputModels`) would
    let them point at it. Additive, but the client would generate two types per model. Leaning:
    first decide whether a plain `z.object()` may count as its own input body (open question 5).
    **Trigger:** a generated client whose request types should carry model names.

## Repository

- **Staged publishing** (far future). npm can hold each CI-published version until a maintainer
  approves it with 2FA (`npm stage publish`, npm 11.15 or later; approve on npmjs.com or with
  `npm stage approve`), so a compromised workflow or CI dependency can't publish alone.
  Decided 2026-11-09: not now; Filip chose direct publishing. *Trigger:* a second person with
  publish rights, or a supply-chain incident that reaches CI. Then switch `release.yml` to
  `npm stage publish --provenance` and untick **Allow npm publish** on the trusted publisher.

## Open questions

Each with a leaning; the user decides.

1. **Response validation** (REVIEW §1.9). The docs now say plainly that responses are types and
   docs only. Leaning: keep it that way, and add an opt-in `validateResponses: "development"`
   that parses (and strips) outside production.
2. **One repository for the three packages?** The manifest types are copied by hand into client
   and docs. Leaning: shared fixtures now (done), and decide a monorepo with a shared types
   package once a second contract change has gone through all three.
3. **Upload routes without a declared size** get the 1 MiB default. Leaning: keep it (safe by
   default) and say so in the release notes; the alternative is a higher default for multipart
   only.
4. **A plain `z.object()` model in request parts.** zod's default object strips unknown keys,
   which input mode writes as no `additionalProperties` and output mode as `false`. So under the
   rule "a request part points at a model only where its input-mode JSON is its body", such a
   model is always written in full in request parts, and most models are plain objects. The
   alternative: count a stripping object as equal to its body, so the ref stays and tells a
   client "send no other keys", which is stricter than the server (it drops them) but never
   wrong for what a client sends. Leaning: the alternative, before 0.2.0 ships, since it changes
   the fixtures again.
