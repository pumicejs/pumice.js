# Streaming

A route can send events while it works instead of one response at the end:
the progress of an export, the words of an answer, a live feed. Declare the
events with `.stream(...)` and write the handler as an async generator.

```ts
// routes/exports/[id]/progress/route.ts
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
```

Events go out as [server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
(`text/event-stream`), with their data as JSON.

---

## Declaring events

`.stream({ name: schema })` takes the place of `.response(...)`: a route has one
or the other, and works with every method. `.body()`, `.query()`, `.throws()`,
procedures, middleware and plugins work as on any other route, and run before
the stream starts.

- **Each `yield` is typed**: `event` is one of the declared names, and `data`
  has to fit that event's schema.
- **Like a response, the data isn't checked at runtime** and unknown keys aren't
  stripped. Pick the fields you send.
- **An event without data** is `z.void()`: `yield { event: "done" }`. It is sent
  with `null`.
- **Names** are letters, digits, `_`, `-` and `.`.

The handler can also return an async iterable instead of being a generator:

```ts
.handle(async (c) => watchOrders(c.params.id, c.signal))
```

The whole handler runs in the request's async context. A store that a middleware
or a tracing library keeps in an `AsyncLocalStorage` is there after every
`yield`, and in the `finally` blocks.

---

## When something fails

**Before the first event**, an error is an ordinary error response with its own
status, as on every other route: the server answers only once the first event is
there. That's the place for "not found" and "not allowed".

**After it**, the response has already started as a `200`, so the error is sent as
the last event, `@error`. Its data is the error envelope plus the `status`:

```text
event: @error
data: {"status":409,"code":"STOPPED","message":"Stopped."}
```

The rules of [`.throws(...)`](./error-handling.md) hold in both cases, and an
unexpected error is logged and reaches the client as a plain 500 without its
details.

A handler that needs more than 15 seconds for its first event gets the response
started without it, so that proxies don't give up. From then on its errors are
`@error` events too. Do the checks first and the slow work after.

---

## When it ends

| The client sees | It means |
| --- | --- |
| `@end` | The handler finished. |
| `@error` | The handler failed. |
| Neither | The stream was cut off: the connection broke, or the server closed. |

`c.signal` aborts when the client leaves or the server closes. Pass it to
whatever the handler waits for (`fetch`, timers, database drivers), so the work
stops with it. A generator is also ended at its next `yield`, and its `finally`
blocks run:

```ts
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
```

A handler that ignores `c.signal` while it waits keeps running until the wait is
over, although nobody is listening.

Bun 1.3 doesn't tell the server that a client left, so there the handler runs to
its end, or until the server closes.

[`server.close()`](./server.md#close--stopping-gracefully) cuts open streams off
instead of waiting for them. A request still waiting for its first event gets a
`503` with the code `SERVER_CLOSING`.

---

## What goes over the wire

```text
event: progress
data: {"percent":50}

: ping

event: done
data: {"url":"/files/export.zip"}

event: @end
data: null
```

- **`: ping`** is a comment that readers skip. It's sent after 15 seconds of
  silence and keeps proxies from closing the connection.
- **The handler waits for the client.** The next event is asked for only when the
  connection can take it, so a slow reader doesn't fill the server's memory.
- **`HEAD`** gets the headers of the stream without running the handler.
- **Reading it**: with `fetch`, or with the browser's `EventSource` for a `GET`.
  `EventSource` connects again whenever a stream ends, so call its `close()` on
  `@end` and `@error`.

---

## Good to know

- **Browsers open at most six HTTP/1.1 connections per origin**, and a stream
  holds one for as long as it runs. Serve long-lived ones over HTTP/2 (usually the
  proxy's job).
- **There's no resuming.** A client that connects again starts the handler from
  the beginning.
- **An `idempotency` key doesn't fit a stream**, and a route that sets both stops
  the server from loading. See [`IdempotencyPlugin`](../plugins/idempotency.md#what-it-doesnt-cover).
- **`LoggerPlugin`** logs the response when it starts, not when the stream ends.

---

## Related

- [Route Builder](./route-builder.md): the other steps of the chain
- [Error Handling](./error-handling.md): the full grammar of `.throws(...)`
- [Server](./server.md): `close()`
