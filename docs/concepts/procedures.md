# Procedures

Procedures are **reusable, typed, per-request building blocks**. They sit
between middleware (broad, directory-scoped) and inline handler code
(narrow, single-route). Use them when several routes need to do the same
thing — load a resource by id, gate access on a flag, sanitize an extra
slice of params — without copy-pasting the code or losing types.

A procedure:

- Has a typed `.config<T>()` that callers must satisfy at the use site.
- Optionally declares `.params(...)` whose keys are **merged with the
  route's params** (route params win on collision).
- Optionally declares `.throws(...)`, the errors it adds to **every route it
  runs on**.
- Runs after request validation and before the route handler, in the order
  attached.
- Returns an object whose shape becomes `c.procedures.<name>` on every
  route that attaches it.
- Inherits the server's plugin context refinements (e.g. `c.auth.data` is
  non-optional inside the procedure when default `authentication.required: true`).

---

## Definition

The chain mirrors the route builder:

```ts
import { z } from "pumice.js";
import { server } from "../server.js";
import { repos } from "../db.js";

export const userProcedure = server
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
    const user = await repos.users.findUnique({ where: { id: c.params.userId } });
    if (!user) throw c.error({ status: 404 });

    if (!c.config.skipOwnershipCheck && user.id !== c.auth.data.user.id) {
      throw c.error({ status: 403, code: "NOT_YOURS" });
    }

    return { user };
  });
```

`server.procedure().handle(...)` returns a **factory**. That's what you
actually attach on a route.

### What `.config<T>()` gives you

The generic is type-only — it doesn't add runtime parsing. Its job is to
make the factory call site typed:

- `userProcedure()` is allowed (config is optional)
- `userProcedure({ skipOwnershipCheck: true })` is type-checked
- `userProcedure({ unknown: true })` is a compile error

Inside the handler, `c.config` is `{ skipOwnershipCheck?: boolean }` — what
the caller passed.

### What `.params(...)` gives you

The procedure's params schema is **merged with the route's params** at
request time. Both contribute keys to `c.params`. If the route and the
procedure declare the same key, the route's schema wins for that key.

At runtime the procedure's handler gets the **merged** params on
`c.params`, as the route handler does; its type shows the keys it declared.

Use `.params(...)` when a procedure is genuinely portable across routes
that share a param naming convention (e.g. `userId` everywhere). When
parameters differ per route, leave it off and read whatever the route
declared.

### What `.throws(...)` gives you

The same three forms as a route's `.throws(...)`. `c.error(...)` in the
handler is typed from it, and every route the procedure runs on gets the
errors, in its contract and in the client and docs manifests, without
repeating them. Without `.throws(...)`, `c.error(...)` takes any 4xx, and a
route with a contract sends those without their data.

[Error Handling](./error-handling.md#throwing-from-procedures) has the rules
for a status that the route and a procedure both declare.

### What the handler must return

An **object** — its keys become the typed `c.procedures.<name>` properties:
`return { user }` gives `c.procedures.user`, and
`return { org, role }` gives `c.procedures.org` and `c.procedures.role`.

If you don't need to contribute anything to `c.procedures`, return nothing
(or `{}`). The procedure still runs (useful for side effects + guards).

---

## Attaching on a route

```ts
import { userProcedure } from "../../procedures/user.js";

server
  .route()
  .procedure(userProcedure({ skipOwnershipCheck: true }),  // typed config
             { applyOnMethods: ["get"] })                  // anyone may read
  .procedure(userProcedure(),                              // default config
             { applyOnMethods: ["patch"] })                // only the owner may edit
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
```

The route needs no `.params(...)` of its own: the procedure's `userId` is
part of every method's params.

A few rules:

- Each `.procedure(factory, options?)` call attaches one entry.
- `applyOnMethods` limits the entry to the listed methods. Other methods
  type `c.procedures.user` as absent (so you can't access it accidentally).
- Attaching the same procedure twice is allowed — they run in attachment
  order. The later attachment's return value overwrites the earlier one on
  `c.procedures.<name>`. Use this for cascade configuration, but be careful
  about side effects.

### Order

Procedures run in attachment order, after validation, before the route
handler. Their return values are merged onto `c.procedures` as they run:

```ts
.procedure(authzProcedure())          // contributes c.procedures.authz
.procedure(billingProcedure(), {      // runs after it, on POST only
  applyOnMethods: ["post"],
})
```

At runtime a later procedure's `c.procedures` already holds what the earlier
ones returned, but its type doesn't have `c.procedures`: a procedure is
defined once, without knowing what runs before it on each route. Give it what
it needs through its config or its own lookup, and combine the results in the
route handler.

---

## How params merge in detail

When the route registers, the params schemas are merged into one object
schema: every attached procedure's, in attachment order, then the route's,
each replacing the keys an earlier one declared. When the request lands, the
URL params are parsed once against it, into a single `c.params` object, so
for a shared key the route's schema decides. Mixed sources must all be
`z.object(...)` schemas.

Two reasons this matters:

- A procedure that requires `userId` works on _any_ route whose URL exposes
  `userId`, regardless of how the route itself names its params schema.
- A route can override a procedure's parsing rule for a shared key
  (e.g. allow a wider numeric range than the procedure's stricter parser).

The merged result is what the procedure's _own_ handler gets at runtime, so
a key the route redeclares reaches the procedure as the route's schema parsed
it. The procedure's type still shows its own schema's version of the key:
keep the two compatible.

---

## Type safety across plugins

Procedures share generics with the server, so plugin context fields and
plugin refinements work inside procedures exactly the way they do in route
handlers:

- `c.auth` is present if `AuthenticationPlugin` is registered.
- `c.ratelimiting` is present if `RatelimitPlugin` is registered.
- If the server's default config sets `authentication.required: true`,
  `c.auth.data` is non-undefined inside the procedure.

This is what lets a procedure like `userProcedure` above reach into
`c.auth.data.user.id` without a null check — the refinement has already
narrowed the type.

The narrowing comes from the server's default config, because a procedure is
typed once, where it's defined. A route that opts out
(`.config({ authentication: { required: false } })`) still runs the
procedure, now with `c.auth.data` possibly `undefined` at runtime, although
the procedure's type says otherwise. A procedure meant for such routes
checks `c.auth.authenticated` or `c.auth.data` itself.

---

## Common patterns

### Resource loader + ownership check

```ts
export const postProcedure = server
  .procedure()
  .params(z.object({ postId: z.coerce.number() }))
  .throws({ 404: z.void(), 403: { NOT_OWNER: z.void() } })
  .handle(async (c) => {
    const post = await repos.posts.findUnique({ where: { id: c.params.postId } });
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
  .patch().body(EditSchema).handle((c) => updatePost(c.procedures.post, c.body));
```

### Feature-flag gate

```ts
export const featureProcedure = server
  .procedure()
  .config<{ flag: string }>()
  .throws({ 404: z.void() })
  .handle(async (c) => {
    const enabled = await featureFlags.isEnabled(c.config.flag, c.auth.data.user.id);
    if (!enabled) throw c.error({ status: 404 });
    return {};
  });

// usage
.procedure(featureProcedure({ flag: "experimental-payments" }))
```

### Procedure that contributes typed data

```ts
export const orgProcedure = server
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
.procedure(orgProcedure())
.get().handle((c) => ({
  org: c.procedures.org,
  role: c.procedures.role,
}));
```

---

## When _not_ to use a procedure

- **Truly one-off logic** — inlining in `.handle(...)` is fine.
- **Directory-wide cross-cutting concerns** (request logging, rate limit
  enforcement, auth) — those belong in [Middleware](./middleware.md) or a
  [Plugin](./plugins.md), not a procedure.
- **Pure helpers that don't read the request context** — those don't need
  the procedure machinery; export a function and call it directly.

Procedures shine when the logic is shared, depends on `c`, and contributes
typed data to downstream code.

---

## Related

- [Route Builder — `.procedure(...)`](./route-builder.md#procedurefactory-applyoptions)
- [Middleware](./middleware.md) — broader scope, no value contribution
- [Plugins](./plugins.md) — for cross-cutting features that should affect every route
