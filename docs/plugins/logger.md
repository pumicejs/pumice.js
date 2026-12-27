# `LoggerPlugin`

Single-line request and response logs for every request that flows through
the server — including 404s and 500s. Installs as a Hono middleware at `*`
so it observes everything before, during, and after the route pipeline.

```ts
import { LoggerPlugin } from "pumice.js";

server.use(new LoggerPlugin());
```

Two lines per request out of the box:

```text
[REQUEST]  GET  /users/7 ip=203.0.113.5 ua="Mozilla/5.0 ..."
[RESPONSE] GET  /users/7 status=200 duration_ms=12 content_length=128
```

An error in a route's hooks, middlewares, procedures or handler is answered by
the framework, which logs each 500 with the stage that failed (`[RouteError]`,
`[HookError]`, ...), so its response line is the ordinary one with the status
sent. An error that escaped every route's own handling, such as one thrown by
a plugin's endpoint, gets a response line with `error=true`, through
`logger.error`.

---

## Identity

- Class: `LoggerPlugin`
- Not marked `unique` — you can register multiple instances if you want
  parallel destinations (rare; piping a single logger to multiple sinks is
  usually cleaner).

---

## Options — `LoggerPluginOptions`

| Field | Type | Default | Effect |
|---|---|---|---|
| `logger` | `{ info(line): void; error(line): void }` | `console` | Where lines go. Swap for pino, winston, etc. |
| `logRequestStart` | `boolean` | `true` | Emit the `[REQUEST]` line when the request begins |
| `logResponseEnd` | `boolean` | `true` | Emit the `[RESPONSE]` line when the response finishes. The `error=true` line is emitted either way |
| `trustProxy` | `boolean \| number` | `false` | Which `X-Forwarded-For` entries the `ip=` field believes; the same option and rules as the rate limiter's [`trustProxy`](./ratelimit.md#plugin-options--ratelimitpluginoptions) |

### Pipe into a structured logger

```ts
import pino from "pino";

const log = pino();

new LoggerPlugin({
  logger: {
    info: (line) => log.info({ line }, "request"),
    error: (line) => log.error({ line }, "request_error"),
  },
});
```

The plugin only calls `logger.info(line: string)` and `logger.error(line: string)`,
where `line` is a pre-formatted text line. If you want structured fields
instead of text, replace the plugin with a small custom plugin that wraps
Hono middleware and emits whatever shape you want.

### Halve log volume (response-only)

```ts
new LoggerPlugin({ logRequestStart: false });
```

Useful when you only care about completed requests + their status.

---

## Log format

### `[REQUEST]` line

```text
[REQUEST] <METHOD> <PATH> ip=<CLIENT_IP> ua="<USER_AGENT>"
```

- `METHOD` — HTTP method.
- `PATH` — `c.req.path` (no query string).
- `CLIENT_IP` — the socket's peer address, or with `trustProxy` the client
  address from `x-forwarded-for` (same rules as the rate limiter's
  `trustProxy`), falling back to `"unknown"`.
- `USER_AGENT` — `User-Agent` header verbatim (or `"unknown"`).

### `[RESPONSE]` line — normal case

```text
[RESPONSE] <METHOD> <PATH> status=<CODE> duration_ms=<MS> content_length=<BYTES_OR_UNKNOWN>
```

- `duration_ms` is wall-clock time from the start of the middleware. For a
  [stream](../concepts/streaming.md) it ends when the response starts.
- `content_length` reads `Content-Length` from the response headers, or
  `"unknown"` when not set (streaming, redirects, etc.).

### `[RESPONSE]` line — an error outside the route pipeline

```text
[RESPONSE] <METHOD> <PATH> status=<CODE> duration_ms=<MS> error=true
```

Written through `logger.error` when an error escaped every route's own
handling: Hono's error handler answered it (usually with a 500), and
`status` is what it sent. A thrown value that isn't an `Error` is logged
with `status=500` and passed on.

### With request IDs

When [`RequestIdPlugin`](./request-id.md) is registered before this plugin,
every line ends in ` request_id=<ID>`.

---

## Plugin contributions

None — no context fields, no route-config keys, no refinement rules.
Pure logging.

---

## Recipes

### Filter by status

`LoggerPlugin` always logs every request. To skip noisy successes:

```ts
new LoggerPlugin({
  logger: {
    info: (line) => {
      if (line.includes("[RESPONSE]") && line.includes("status=200")) return;
      console.info(line);
    },
    error: console.error,
  },
});
```

For more sophisticated routing (per-route, per-path), write a small custom
plugin that wraps `app.use("*", ...)` directly and runs whatever logic
you want.

### Correlate with request ids

Register [`RequestIdPlugin`](./request-id.md) before `LoggerPlugin`: every line
then ends in `request_id=...`, and `c.requestId` is there for your own log
lines, so all lines of one request can be found together.

---

## Related

- [Plugins](../concepts/plugins.md) — the extension model
- [Middleware](../concepts/middleware.md) — for per-directory logging
