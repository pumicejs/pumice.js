# Error Handling

`pumice.js` errors are **declared up front** via `.throws({...})`, on a route, a
[procedure](./procedures.md) or a [middleware](./middleware.md), then
**thrown** from inside the handler. The framework matches the thrown value
against the declaration, validates the payload, and serializes through the
[error envelope](./response-envelope.md).

The shape of `c.error(...)` and what `throw <status>` does are both
constrained by what you declare — you can't throw a status you didn't
declare, and you can't pass a code that isn't in the relevant code-map.

This page covers the three forms of `.throws(...)`, how `c.error(...)` is
typed, the framework's own error responses, and patterns for handling
unexpected exceptions.

---

## The three forms of throws entries

`.throws({...})` is keyed by HTTP status; each value can be one of three
shapes.

### 1. Schema form

```ts
.throws({ 404: z.void() })
.throws({ 422: z.object({ field: z.string(), reason: z.string() }) })
```

The status's payload is a single Zod schema:

- `z.void()` — empty body. Enables shorthand `throw <status>`.
- Any other schema — payload validated against it; `c.error({ status, data })`
  requires matching `data`.

### 2. Descriptor form

```ts
.throws({
  409: {
    message: "Resource is in a conflicting state.",
    data: z.object({ existingId: z.number() }),
    issues: z.array(z.object({ path: z.array(z.string()) })).optional(),
  },
})
```

Descriptor fields:

- `message` — default `message` for this status (overridable via
  `c.error({ message: "..." })`).
- `data` — Zod schema for the optional payload.
- `issues` — Zod schema for an optional `issues` array (useful for
  validation-style error breakdowns).

### 3. Code-map form

```ts
.throws({
  401: {
    INVALID_CREDENTIALS: { message: "Wrong email or password." },
    EXPIRED:             { message: "Session expired." },
    LOCKED:              {
      message: "Account is locked.",
      data: z.object({ unlocksAt: z.iso.datetime() }),
    },
  },
})
```

A keyed map of `code → descriptor`. `c.error({ status, code, ... })` is
typed to require one of the listed codes. Use this whenever a status
covers multiple distinct failure modes that clients should branch on.

You can nest schema/descriptor forms inside code-map entries — each code
gets its own validation rules.

---

## How `c.error(...)` is typed

The framework reads your `.throws(...)` declaration and constrains
`c.error(...)` accordingly:

```ts
.throws({
  404: z.void(),
  409: { message: "Conflict.", data: z.object({ existingId: z.number() }) },
  401: { INVALID_CREDENTIALS: { message: "Bad credentials." } },
})
.handle((c) => {
  throw c.error({ status: 404 });                                       // OK
  throw c.error({ status: 409, data: { existingId: 7 } });              // OK
  throw c.error({ status: 401, code: "INVALID_CREDENTIALS" });          // OK
  throw c.error({ status: 401, code: "FOO" });                          // compile error
  throw c.error({ status: 418 });                                       // compile error
  throw c.error({ status: 409 });                                       // compile error (data missing)
});
```

Optional overrides accepted on every form:

- `message: string` — overrides the descriptor's default.
- `issues: ...` — only valid when declared at the matching declaration.
- `data: ...` — only valid (and typed) when declared at the matching declaration.

The result of `c.error(...)` is a special tagged value that, when thrown,
short-circuits the route pipeline and produces the matching error envelope.

---

## Shorthand `throw <status>`

For statuses you declared as `z.void()`, you can throw the status as a
bare number:

```ts
.throws({ 404: z.void(), 410: z.void() })
.handle(async (c) => {
  const item = await db.items.find(c.params.id);
  if (!item) throw 404;
  if (item.archived) throw 410;
  return item;
});
```

The shorthand only works for `z.void()` declarations because there's no
payload to provide. For everything else, use `c.error({...})`.

---

## Undeclared errors

The types keep you to what you declared, but a plain `throw 404`, or an error
from shared code, can still reach a route that doesn't list it. Such a 4xx is
sent with its own status, code and message, **without its `data` and
`issues`** (nothing has declared them fit to send), and logged once per route,
status and code:

```text
[UndeclaredError] PATCH /posts/:postId -> 410 GONE isn't in a .throws() of the route, its procedures or its middleware, …
```

Add it to a `.throws(...)` and the clients generated from the manifest know it
too. A route that declares no `.throws(...)` at all may throw any 4xx, with
data; so may a procedure or middleware that declares none, on such a route.

Two things still answer with a 500: a declared error whose `data` or `issues`
break their schema, and any status outside 4xx.

---

## Throwing from procedures

A procedure declares the errors it throws itself, in the same three forms.
Throwing short-circuits the route just like throwing from the handler, so the
procedure doesn't need to return a value when it throws:

```ts
export const postProcedure = server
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
```

Every route the procedure runs on gets these errors in its contract and in the
manifests, next to its own; `applyOnMethods` is respected. The route declares
only what its handler throws:

```ts
server
  .route()
  .procedure(postProcedure())                                  // 404, 403 NOT_OWNER
  .patch()
  .body(z.object({ title: z.string() }))
  .throws({ 409: { TITLE_TAKEN: { message: "Title taken." } } }) // and 409 TITLE_TAKEN
  .handle((c) => renamePost(c.procedures.post, c.body));
```

When a route, its procedures and its middleware declare the **same status**:

- Different codes add up: `403: { NOT_OWNER }` and `403: { READ_ONLY }` make a
  403 with both.
- The same status or code twice is fine while `data` and `issues` match. The
  route's `message` wins, then the last procedure's, then the innermost
  middleware's.
- Anything else has no single type a client could rely on, so the server
  **refuses to load** and names the route: different `data` or `issues` for the
  same status or code, or a status with codes in one place and without in the
  other.

`c.error(...)` in the route's handler takes what the route declares, not what
its procedures and middleware do.

---

## Throwing from middleware

A middleware declares its errors the same way, and every route in its folder
and below gets them, for every method:

```ts
// src/routes/(staff)/middleware.ts
server
  .middleware()
  .throws({ 403: { STAFF_ONLY: { message: "Staff only." } } })
  .handle(async (c, next) => {
    if (!c.auth.data?.user.isStaff) {
      throw c.error({ status: 403, code: "STAFF_ONLY" });
    }
    return next();
  });
```

They add up with the errors of the route and its procedures by the rules above.
A contradiction stops the server from loading here too, so give a middleware's
errors their own codes: a `403: z.void()` in one of the routes below wouldn't
fit next to the `403: { STAFF_ONLY }` above.

Throwing after `await next()` works as well, and replaces the route's response.

A `Response` that a middleware returns, for example from
`createApiJsonErrorResponse(...)`, is sent as it is: it isn't checked against
the contract, and the manifests don't list it.

---

## Throwing in a stream

On a [`.stream(...)`](./streaming.md#when-something-fails) route the same rules
hold. An error before the first event is an ordinary error response; a later one
is sent as the stream's last event, `@error`, with its `status` in the data.

---

## Framework-generated errors

These status codes can arrive at the client without any explicit `throws`
declaration:

| Status | Cause | Code in body |
|---|---|---|
| `400` | Validation failure of `body` / `query` / `headers` / `params` / files | Zod-derived; includes `issues` |
| `400` | `IdempotencyPlugin`: no key where one is required, or a malformed one | `"IDEMPOTENCY_KEY_REQUIRED"`, `"IDEMPOTENCY_KEY_INVALID"` |
| `401` | `AuthenticationPlugin` when `required` and request is anonymous | `"UNAUTHORIZED"` |
| `403` | `ClientGenerationPlugin` / `DocsPlugin` authenticator rejected | `"FORBIDDEN"` (overridable) |
| `404` | URL didn't match any route | `"NOT_FOUND"` |
| `409` | `IdempotencyPlugin`: the first request with the key is still running | `"IDEMPOTENCY_IN_PROGRESS"` |
| `413` | Request body above the route's `bodyLimit` (default 1 MiB) | `"PAYLOAD_TOO_LARGE"` |
| `422` | `IdempotencyPlugin`: the key was used for another request | `"IDEMPOTENCY_KEY_REUSED"` |
| `429` | `RatelimitPlugin` bucket exceeded or hard-blocked | `"RATE_LIMITED"` (overridable) |
| `500` | Uncaught error inside a handler / procedure / middleware | `"INTERNAL_ERROR"` |

All of them use the [error envelope](./response-envelope.md).

For 500s, the uncaught error is logged (so `LoggerPlugin` will see it),
and the body is intentionally generic — never leak handler exceptions to
the client. Convert known failure modes into explicit `.throws(...)`
entries to keep the client contract honest.

---

## Patterns

### Re-throw to escalate

You can read a thrown `c.error(...)` value and re-throw it to bubble it up
unchanged. Useful when wrapping logic in a try / catch for side effects:

```ts
try {
  await doIt();
} catch (e) {
  await audit.log("attempt", e);
  throw e;   // preserves the typed error envelope
}
```

### Map an underlying error to a typed error

When calling into a lower-level library, convert opaque errors into typed
envelope errors at the boundary:

```ts
.throws({ 409: { CONFLICT: { message: "Database state conflict." } } })
.handle(async (c) => {
  try {
    return await db.transaction(async () => doWork());
  } catch (e) {
    if (e instanceof db.UniqueConstraintError) {
      throw c.error({ status: 409, code: "CONFLICT" });
    }
    throw e;   // unexpected: logged, answered with a generic 500
  }
});
```

### Validation-style errors with `issues`

Use the `issues` slot for structured field-level validation breakdowns:

```ts
.throws({
  422: {
    message: "Invalid input.",
    issues: z.array(z.object({
      field: z.string(),
      reason: z.string(),
    })),
  },
})
.handle((c) => {
  const issues: Array<{ field: string; reason: string }> = [];
  if (!c.body.email.includes("@")) issues.push({ field: "email", reason: "Invalid email" });
  if (c.body.password.length < 8)  issues.push({ field: "password", reason: "Too short" });
  if (issues.length > 0) {
    throw c.error({ status: 422, issues });
  }
  return doIt(c.body);
});
```

### Code-maps for tiered failures

```ts
.throws({
  402: {
    PAYMENT_REQUIRED:        { message: "Subscription required." },
    PLAN_NOT_INCLUDED:       { message: "Your plan doesn't include this feature." },
    TRIAL_EXPIRED:           { message: "Trial period ended." },
  },
})
.handle(async (c) => {
  const tier = c.auth.data.user.tier;
  if (tier === "none")    throw c.error({ status: 402, code: "PAYMENT_REQUIRED" });
  if (tier === "free")    throw c.error({ status: 402, code: "PLAN_NOT_INCLUDED" });
  if (tier === "expired") throw c.error({ status: 402, code: "TRIAL_EXPIRED" });
  return doIt();
});
```

Clients can switch on `body.code` for per-case UI. A client generated by
[`@pumicejs/client`](../plugins/client-generation.md) has the declared statuses,
codes and data as types.

---

## Related

- [Response Envelope](./response-envelope.md) — body shape of success and error
- [Route Builder — `.throws(...)`](./route-builder.md#throwsschemamap)
- [Procedures](./procedures.md) — share error logic across routes
