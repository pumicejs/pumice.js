import { once } from "node:events";
import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { z } from "zod";
import { assertStreamSchema, HEARTBEAT_MS } from "../src/http/event-stream.js";
import { call } from "./helpers.js";
import { server } from "./fixtures/apps/streams/server.js";
import { server as idempotent } from "./fixtures/apps/streams-idempotent/server.js";
import { watchers } from "./fixtures/apps/streams/watchers.js";
import { found, requestStore } from "./fixtures/apps/streams/request-store.js";

type SentEvent = { event: string; data: unknown };

/** The events in a finished stream's text, read as the SSE format defines. */
function eventsOf(text: string): SentEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block !== "" && !block.startsWith(":"))
    .map((block) => {
      const [event, data, ...rest] = block.split("\n");
      expect(rest).toEqual([]);
      return {
        event: event!.replace(/^event: /, ""),
        data: JSON.parse(data!.replace(/^data: /, "")) as unknown,
      };
    });
}

let errorLog: MockInstance<typeof console.error>;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  watchers.ignoreSignal = false;
  await server.load();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a .stream() route", () => {
  it("sends the events it yields, then @end", async () => {
    const { status, headers, body } = await call(server, "/numbers?count=2");
    expect(status).toBe(200);
    expect(headers.get("content-type")).toBe("text/event-stream");
    expect(headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(headers.get("x-accel-buffering")).toBe("no");
    expect(eventsOf(body as string)).toEqual([
      { event: "number", data: { value: 1 } },
      { event: "number", data: { value: 2 } },
      { event: "done", data: null },
      { event: "@end", data: null },
    ]);
  });

  it("takes a body on a write", async () => {
    const { body } = await call(server, "/chat", {
      method: "POST",
      json: { prompt: "hi there" },
    });
    expect(eventsOf(body as string).slice(0, 2)).toEqual([
      { event: "token", data: "hi" },
      { event: "token", data: "there" },
    ]);
  });

  it("validates the request before it starts", async () => {
    const { status, body } = await call(server, "/numbers?count=many");
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("runs behind its middleware, and may return its stream", async () => {
    expect(await call(server, "/guarded")).toMatchObject({
      status: 403,
      body: { code: "LOCKED" },
    });
    const { body } = await call(server, "/guarded", {
      headers: { "x-key": "open" },
    });
    // A line break in the data stays inside its JSON.
    expect(eventsOf(body as string)[0]).toEqual({
      event: "letter",
      data: "a\nb",
    });
  });

  it("answers HEAD without running the handler", async () => {
    const { status, headers, body } = await call(server, "/watch", {
      method: "HEAD",
    });
    expect(status).toBe(200);
    expect(headers.get("content-type")).toBe("text/event-stream");
    expect(body).toBe("");
    expect(watchers.running).toBe(0);
  });
});

describe("a .stream() that can't work", () => {
  it.each([
    [{ stream: {} }, /needs at least one event/],
    [{ stream: { "@end": z.void() } }, /"@end" can't be an event name/],
    [{ stream: { "a\nb": z.void() } }, /can't be an event name/],
    [{ stream: { a: z.void() }, response: z.void() }, /keep one of them/],
  ])("stops the server from loading: %o", (schema, message) => {
    expect(() => assertStreamSchema(schema, "GET /x")).toThrow(message);
  });

  it("includes one with an idempotency key", async () => {
    await expect(idempotent.load()).rejects.toThrow(/can't have `idempotency`/);
  });
});

describe("the types of a .stream() route", () => {
  it("tie each event to its data", () => {
    const declare = () =>
      server
        .route()
        .get()
        .stream({
          progress: z.object({ percent: z.number() }),
          done: z.void(),
        });

    // Never called: it's here for the compiler.
    const compiles = () => {
      declare().handle(async function* (c) {
        c.signal satisfies AbortSignal;
        yield { event: "progress", data: { percent: 1 } };
        yield { event: "done" };
      });
      // @ts-expect-error the data belongs to another event
      declare().handle(async function* () {
        yield { event: "progress", data: { url: "/x" } };
      });
      // @ts-expect-error the event isn't declared
      declare().handle(async function* () {
        yield { event: "nope" };
      });
      // @ts-expect-error a response instead of a stream
      declare().handle(() => ({ percent: 1 }));
      server
        .route()
        .get()
        // @ts-expect-error only streaming routes have a signal
        .handle((c) => c.signal);
    };
    expect(compiles).toBeTypeOf("function");
  });
});

describe("the async context of a stream", () => {
  beforeEach(() => {
    found.length = 0;
  });

  it("is the request's for the whole handler", async () => {
    await call(server, "/context");
    expect(found).toEqual([
      { step: "start", store: "request" },
      { step: "after the first event", store: "request" },
      { step: "after the second event", store: "request" },
      { step: "finally", store: "request" },
    ]);
  });

  it("is the request's when the client's leaving ends the handler", async () => {
    const response = await server.fetch(new Request("http://test/context"));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await vi.waitFor(() =>
      expect(found.at(-1)).toEqual({ step: "finally", store: "request" }),
    );
  });

  it("is the request's when a late error is logged", async () => {
    const stores: Array<string | undefined> = [];
    errorLog.mockImplementation(() => stores.push(requestStore.getStore()));
    await call(server, "/context?fail=true");
    expect(stores).toEqual(["request"]);
  });
});

describe("an error in a stream", () => {
  it("is an ordinary error response before the first event", async () => {
    expect(await call(server, "/jobs/7?after=0")).toMatchObject({
      status: 409,
      body: { code: "STOPPED", message: "Stopped.", data: { id: "7" } },
    });
  });

  it("is the last event after it, with the status", async () => {
    const { status, body } = await call(server, "/jobs/7?after=1");
    expect(status).toBe(200);
    expect(eventsOf(body as string)).toEqual([
      { event: "step", data: 1 },
      {
        event: "@error",
        data: {
          status: 409,
          code: "STOPPED",
          message: "Stopped.",
          data: { id: "7" },
        },
      },
    ]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("keeps a bug's details in the log, before and after the first event", async () => {
    const early = await call(server, "/failing?how=early");
    expect(early).toMatchObject({
      status: 500,
      body: { code: "INTERNAL_ERROR" },
    });
    const late = await call(server, "/failing?how=late");
    expect(eventsOf(late.body as string).at(-1)).toMatchObject({
      event: "@error",
      data: { status: 500, code: "INTERNAL_ERROR" },
    });

    expect(JSON.stringify([early.body, late.body])).not.toContain("hunter2");
    expect(errorLog).toHaveBeenCalledTimes(2);
    const [line, error] = errorLog.mock.calls[1]!;
    expect(line).toMatch(
      `[RouteError] GET /failing -> 500 INTERNAL_ERROR request_id=${late.headers.get("x-request-id")}`,
    );
    expect(error).toMatchObject({ message: "db password: hunter2" });
  });

  it("covers what plain JavaScript can yield or return by mistake", async () => {
    const undeclared = await call(server, "/failing?how=undeclared");
    expect(eventsOf(undeclared.body as string)).toMatchObject([
      { event: "ok" },
      { event: "@error", data: { status: 500 } },
    ]);
    expect((await call(server, "/failing?how=no-iterable")).status).toBe(500);
    expect(errorLog.mock.calls.map(([, error]) => error)).toMatchObject([
      { message: /with an event \.stream\(\) declares \(ok\)/ },
      { message: /has to be an async generator/ },
    ]);
  });
});

describe("the end of a stream that wouldn't end", () => {
  /** Opens `/watch` over a real socket and waits for its first event. */
  async function watch(port: number) {
    const request = httpRequest({ host: "127.0.0.1", port, path: "/watch" });
    request.on("error", () => {});
    request.end();
    const [response] = (await once(request, "response")) as [IncomingMessage];
    response.setEncoding("utf8");
    let text = "";
    response.on("data", (chunk: string) => (text += chunk));
    response.on("error", () => {});
    await once(response, "data");
    return {
      leave: () => request.destroy(),
      ended: once(response, "end").then(() => text),
    };
  }

  const listen = async () =>
    (await server.listen({ port: 0, hostname: "127.0.0.1" })).port;

  afterEach(() => server.close());

  it("ends the handler when the client leaves", async () => {
    const watcher = await watch(await listen());
    expect(watchers.running).toBe(1);
    watcher.ended.catch(() => {});
    watcher.leave();
    await vi.waitFor(() => expect(watchers.running).toBe(0));
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("ends the handler when the response body is cancelled in-process", async () => {
    const response = await server.fetch(new Request("http://test/watch"));
    const reader = response.body!.getReader();
    await reader.read();
    expect(watchers.running).toBe(1);
    await reader.cancel();
    await vi.waitFor(() => expect(watchers.running).toBe(0));
  });

  it("cuts it off when the server closes, without an @end", async () => {
    const watcher = await watch(await listen());
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(eventsOf(await watcher.ended)).toEqual([
      { event: "started", data: null },
    ]);
    expect(watchers.running).toBe(0);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("doesn't wait for a handler that ignores the signal", async () => {
    watchers.ignoreSignal = true;
    const watcher = await watch(await listen());
    await server.close();
    await watcher.ended;
    expect(watchers.running).toBe(1);
    watchers.running = 0;
  });

  it("answers 503 when the server closes before the first event", async () => {
    const port = await listen();
    const response = fetch(`http://127.0.0.1:${port}/watch?silent=true`);
    await vi.waitFor(() => expect(watchers.running).toBe(1));
    await server.close();
    expect((await response).status).toBe(503);
    expect(await (await response).json()).toMatchObject({
      code: "SERVER_CLOSING",
    });
    expect(watchers.running).toBe(0);
  });

  it("streams again after the server listens again", async () => {
    await listen();
    await server.close();
    const watcher = await watch(await listen());
    expect(watchers.running).toBe(1);
    await server.close();
    await watcher.ended;
  });
});

describe("a quiet stream", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const read = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    new TextDecoder().decode((await reader.read()).value);

  it("gets a ping when nothing happens for a while", async () => {
    const response = await server.fetch(new Request("http://test/watch"));
    const reader = response.body!.getReader();
    expect(await read(reader)).toContain("event: started");
    const next = read(reader);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(await next).toBe(": ping\n\n");
    await reader.cancel();
  });

  it("is answered after one heartbeat even without a first event", async () => {
    const answer = server.fetch(new Request("http://test/watch?silent=true"));
    await vi.waitFor(() => expect(watchers.running).toBe(1));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    const response = await answer;
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(await read(reader)).toBe(": ping\n\n");
    await reader.cancel();
    await vi.waitFor(() => expect(watchers.running).toBe(0));
  });
});
