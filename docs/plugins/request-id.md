# `RequestIdPlugin`

Gives every request an ID, so the error someone reports can be matched to its
log lines.

```ts
import { LoggerPlugin, RequestIdPlugin } from "pumice.js";

server
  .use(RequestIdPlugin()) // first, so the logger already has the ID
  .use(new LoggerPlugin());
```

```text
[REQUEST] POST /orders ip=203.0.113.5 ua="Mozilla/5.0 ..." request_id=0b7e...
[RouteError] POST /orders -> 500 INTERNAL_ERROR request_id=0b7e...
[RESPONSE] POST /orders status=500 duration_ms=12 content_length=unknown request_id=0b7e...
```

---

## Identity

- Factory: `RequestIdPlugin(options)`
- Id: `"pumice.js/request-id"`
- `unique: true` — registering twice throws.

---

## Options — `RequestIdPluginOptions`

| Field | Type | Default | Effect |
|---|---|---|---|
| `acceptIncoming` | `boolean` | `true` | Keep the ID a request arrives with in `x-request-id`. `false`: every request gets a new one |
| `generate` | `() => string` | random UUID | Creates an ID |

With `acceptIncoming`, one ID follows a request through a gateway and several
services. Anyone can send that header, so only 1 to 128 letters, digits, `.`,
`_` and `-` are accepted; anything else is replaced. Use the ID to find log
lines, never to decide something: two requests can carry the same one.

---

## What it adds

- **`c.requestId`** — in handlers, procedures, middlewares and authenticators:

  ```ts
  server.route().post().handle(async (c) => {
    log.info({ requestId: c.requestId }, "creating order");
    // ...
  });
  ```

- **`x-request-id` on every response**, 404s and errors included. When
  `CorsPlugin` allows the request's origin, the header is added to
  `Access-Control-Expose-Headers`, since scripts on other origins can't read it
  otherwise.
- **`request_id=...` at the end of log lines**: the ones the framework writes
  for a 500, and both of `LoggerPlugin`'s. `LoggerPlugin`'s `[REQUEST]` line has
  it only when `RequestIdPlugin` is registered first.

The ID isn't in the response body. `@pumicejs/client` reads the header and has
it as `error.requestId`.

---

## Related

- [`LoggerPlugin`](./logger.md)
- [Plugins](../concepts/plugins.md) — the extension model
