# `IdempotencyPlugin`

Lets a client retry a write without it happening twice.

When the answer to "create an order" gets lost, the client can't tell whether
the order exists, and trying again may create a second one. With this plugin it
sends a random `Idempotency-Key` with the request and the same key with every
retry. The first request runs; a repeat gets the first one's response back.

```ts
import { IdempotencyPlugin } from "pumice.js";

server.use(IdempotencyPlugin());

// routes/orders/route.ts
server
  .route()
  .post()
  .config({ idempotency: { required: true } })
  .body(CreateOrder)
  .handle((c) => orders.create(c.body));
```

```http
POST /orders
Idempotency-Key: 5f0c7a52-6a0e-4c0e-9d0b-0a2f8f1c7e11
```

The key belongs to the **action**, not to the request: create it once, when the
user presses the button or opens the form, and reuse it for each retry.

---

## Identity

- Factory: `IdempotencyPlugin(options)`
- Id: `"pumice.js/idempotency"`
- `unique: true` — registering twice throws.

---

## Route config — `idempotency`

| Value | Effect |
|---|---|
| not set, `false` | The route ignores the header |
| `true` | A request with a key runs once; one without runs as usual |
| `{ required: true }` | A request without a key is refused with a 400 |

It applies to `POST`, `PUT`, `PATCH` and `DELETE`. As a server default, or in a
route's own `.config()`, it covers every write, and reads ignore it:

```ts
server.config({ routes: { idempotency: true } });
```

Turning it on in a `GET` or `OPTIONS` method's own `.config()` would do nothing,
so it is a compile error that says so; `idempotency: false` there is fine.

Clients generated with `@pumicejs/client` take an `idempotencyKey` option on
the routes that honor one, mandatory where it's required.

---

## Options — `IdempotencyPluginOptions`

| Field | Type | Default | Effect |
|---|---|---|---|
| `store` | `IdempotencyStore` | `new InMemoryIdempotencyStore()` | Where keys and responses are kept. The default works for a **single process** only and forgets everything on a restart |
| `ttl` | `number` (ms) | 24 hours | How long a response is remembered |
| `lockTimeout` | `number` (ms) | 1 minute | How long a running request holds its key. Frees the key of a process that died mid-request. Set it above your slowest handler: once it has passed, a retry runs a second time |
| `userId` | `(c: Context) => string \| undefined \| Promise<...>` | `c.auth?.data?.user?.id` | Whose key it is |

### Keys belong to a user

Two users may send the same key, and neither gets the other's response. The
default finds the user where `AuthenticationPlugin` usually puts it. If the
request is authenticated but has no `c.auth.data.user.id`, it fails with a 500
whose log line says to pass `userId`.

The plugin can't notice the missing user when the auth state is elsewhere: with
`AuthenticationPlugin`'s `field` option, or when a middleware does the
authentication. Pass `userId` there. Requests without a user share one set of
keys.

---

## What happens to a request with a key

| Situation | Answer |
|---|---|
| New key | The route runs. A response below 400 is remembered |
| Same key, same request | The remembered response, with `Idempotency-Replayed: true` |
| Same key, still running | 409 `IDEMPOTENCY_IN_PROGRESS`, with `Retry-After: 1` |
| Same key, other method, path, query or body | 422 `IDEMPOTENCY_KEY_REUSED` |
| No key, but required | 400 `IDEMPOTENCY_KEY_REQUIRED` |
| Not 1 to 255 visible ASCII characters | 400 `IDEMPOTENCY_KEY_INVALID` |

Authentication, rate limits and directory middlewares run for every request, so
a repeat from a user who has been locked out since is still refused. Validation,
procedures and the handler are skipped for a repeat: a procedure that would now
say "already paid" doesn't get in the way.

### Errors aren't remembered

After a 4xx or 5xx the key is free again, and a retry runs. That lets a client
recover from a temporary failure, but the plugin can't undo what a handler did
before it failed. Do its writes in one transaction, so it either finishes or
leaves nothing behind.

When the store can't be reached, the request isn't run and gets a 500. If it
fails only afterwards, the client gets its answer and the framework logs
`[IdempotencyStoreError]`; a retry is then refused until `lockTimeout` has
passed, and runs after that.

### What it doesn't cover

- **Event streams.** A [`.stream(...)`](../concepts/streaming.md) route that sets
  `idempotency` stops the server from loading. With the key on by default for the
  whole server, and for a `text/event-stream` response you build yourself, the
  stream is passed on and not remembered: a repeat runs again. Leave `idempotency` off for any other response that streams
  without an end: the plugin reads a response whole before sending it.
- **Handlers that read `c.req.raw.body` themselves.** The plugin has read the
  body by then to compare it. Use `c.req.arrayBuffer()` and its siblings.

---

## Several processes: your own store

With more than one process the keys have to live somewhere they share.
Implement `IdempotencyStore`; records are plain JSON.

| Method | What it must do | With Redis 7 |
|---|---|---|
| `claim(key, record, ttlMs)` | Store the record unless the key has one, **atomically**. Resolve to `undefined`, or to the record that was there | `SET key record NX GET PX ttlMs` |
| `complete(key, record, ttlMs)` | Replace the record, if its `attempt` is still the stored one | A Lua script that compares `attempt`, then `SET ... PX` |
| `release(key, attempt)` | Delete the record, if `attempt` is still the stored one | A Lua script that compares `attempt`, then `DEL` |

The comparison matters when a handler outlives `lockTimeout`: by then the key
may belong to a retry.

---

## With `CorsPlugin`

A browser on another origin may only send the header if CORS allows it. If you
set `allowHeaders`, add `"Idempotency-Key"`; without the option every requested
header is allowed.

---

## Related

- [`AuthenticationPlugin`](./authentication.md)
- [Middleware — Execution order](../concepts/middleware.md#execution-order)
