import { AsyncLocalStorage } from "node:async_hooks";
import { isZodSchema } from "../schema/guards.js";
import type { RouteSchema, RouteStreamSchema } from "../types/schema.js";
import { createApiJsonErrorResponse } from "./json-envelope.js";

/**
 * How long a stream stays silent before a ping goes out, in milliseconds.
 * Below the idle timeout of common proxies (nginx: 60 s), which would cut it.
 */
export const HEARTBEAT_MS = 15_000;

/** A comment line: it keeps the connection open, and readers skip it. */
const PING = ": ping\n\n";

/**
 * The framework's own events. The `@` keeps them apart from a route's, whose
 * names can't have one. A stream that stops without either was cut off.
 */
const END_EVENT = "@end";
const ERROR_EVENT = "@error";

const EVENT_NAME_PATTERN = /^[\w.-]+$/;

const STREAM_HEADERS = {
  "content-type": "text/event-stream",
  // `no-transform` keeps proxies from buffering the stream to compress it.
  "cache-control": "no-cache, no-transform",
  // nginx buffers responses unless told not to.
  "x-accel-buffering": "no",
};

/**
 * Fails for a stream declaration that can't work, naming the route (`where`),
 * so the server doesn't load with it.
 */
export function assertStreamSchema(
  schema: RouteSchema | undefined,
  where: string,
): void {
  if (schema?.stream === undefined) {
    return;
  }
  if (schema.response !== undefined) {
    throw new Error(
      `${where} has both .stream() and .response(). A route sends events or one response: keep one of them.`,
    );
  }
  const events = Object.entries(schema.stream);
  if (events.length === 0) {
    throw new Error(`${where}: .stream() needs at least one event.`);
  }
  for (const [name, dataSchema] of events) {
    if (!EVENT_NAME_PATTERN.test(name)) {
      throw new Error(
        `${where}: ${JSON.stringify(name)} can't be an event name. Use letters, digits, "_", "-" and ".".`,
      );
    }
    if (!isZodSchema(dataSchema)) {
      throw new Error(`${where}: the event "${name}" needs a zod schema.`);
    }
  }
}

/** The streams a server has open, so closing it can end them. */
export class OpenStreams {
  private readonly controllers = new Set<AbortController>();
  private closed = false;

  /**
   * The controller of a new stream, aborted when the client leaves or the
   * server closes. Whoever ends the stream first aborts it.
   */
  public open(request: Request): AbortController {
    const controller = new AbortController();
    if (this.closed || request.signal.aborted) {
      controller.abort();
      return controller;
    }

    const { signal } = controller;
    request.signal.addEventListener("abort", () => controller.abort(), {
      once: true,
      signal,
    });
    this.controllers.add(controller);
    signal.addEventListener(
      "abort",
      () => this.controllers.delete(controller),
      { once: true },
    );
    return controller;
  }

  /** Ends every open stream, and each one opened until {@link reopen}. */
  public close(): void {
    this.closed = true;
    for (const controller of [...this.controllers]) {
      controller.abort();
    }
  }

  public reopen(): void {
    this.closed = false;
  }
}

/** The response to a `HEAD` request: the headers, without starting the stream. */
export function eventStreamHead(): Response {
  return new Response(null, { headers: STREAM_HEADERS });
}

function formatEvent(event: string, data: unknown): string {
  // JSON has no line breaks of its own, so the data is always one line. A void
  // event sends `null`: readers drop an event without data.
  return `event: ${event}\ndata: ${JSON.stringify(data) ?? "null"}\n\n`;
}

/** What a handler yielded, as text to send. */
function formatYielded(value: unknown, declared: RouteStreamSchema): string {
  const event =
    typeof value === "object" && value !== null && "event" in value
      ? value.event
      : undefined;
  if (typeof event !== "string" || !Object.hasOwn(declared, event)) {
    throw new Error(
      `A streaming handler yields { event, data } with an event .stream() declares (${Object.keys(declared).join(", ")}), not ${JSON.stringify(event) ?? typeof value}.`,
    );
  }
  // An object, as the `"event" in value` check above found.
  return formatEvent(event, (value as { data?: unknown }).data);
}

function iteratorOf(result: unknown): AsyncIterator<unknown> {
  if (
    typeof result !== "object" ||
    result === null ||
    !(Symbol.asyncIterator in result)
  ) {
    throw new Error(
      "The handler of a .stream() route has to be an async generator (async function*), or return an async iterable.",
    );
  }
  // `Symbol.asyncIterator in result` is checked above; what it yields isn't known.
  return (result as AsyncIterable<unknown>)[Symbol.asyncIterator]();
}

/** The error an aborted wait rejects with, whichever API it was. */
function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export type EventStreamOptions = {
  /** Runs the route's handler. */
  handle: () => unknown;
  /** The events the route declares. */
  events: RouteStreamSchema;
  /** From {@link OpenStreams.open}. */
  controller: AbortController;
  /** Logs what the handler threw, and makes the error response for it. */
  toErrorResponse: (error: unknown) => Promise<Response>;
};

/** One piece of the stream; the last one closes it. */
type Chunk = { text: string; isLast: boolean };

/**
 * Runs a streaming handler and answers with its events.
 *
 * It answers once the first event is there, so an error before it is still an
 * ordinary error response. A handler that takes longer than a heartbeat for
 * its first event gets the response started without it.
 */
export async function respondWithEvents({
  handle,
  events,
  controller,
  toErrorResponse,
}: EventStreamOptions): Promise<Response> {
  const { signal } = controller;
  // For the app's code that runs once the response has started: the connection
  // calls it from outside the request, where the `AsyncLocalStorage` of a
  // middleware or a tracing library would be empty.
  const inRequestContext = AsyncLocalStorage.snapshot();
  const aborted = new Promise<undefined>((resolve) => {
    if (signal.aborted) {
      resolve(undefined);
    }
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });

  let iterator: AsyncIterator<unknown> | undefined;
  const nextChunk = async (): Promise<Chunk> => {
    signal.throwIfAborted();
    if (!iterator) {
      const result = await handle();
      signal.throwIfAborted();
      iterator = iteratorOf(result);
    }
    const next = await iterator.next();
    return next.done
      ? { text: formatEvent(END_EVENT, null), isLast: true }
      : { text: formatYielded(next.value, events), isLast: false };
  };

  /**
   * Ends the handler's work. The response is over by then, so what the handler
   * still throws is only logged, unless it's the abort itself.
   */
  const stop = (running?: Promise<unknown>): void => {
    controller.abort();
    const logLate = async (work: () => Promise<unknown> | undefined) => {
      try {
        await work();
      } catch (error) {
        if (!isAbortError(error)) {
          await toErrorResponse(error);
        }
      }
    };
    inRequestContext(() => {
      void logLate(() => running);
      void logLate(() => iterator?.return?.());
    });
  };

  const first = nextChunk();
  let heartbeat: NodeJS.Timeout | undefined;
  let isWaiting: boolean;
  try {
    const started = await Promise.race([
      first,
      aborted,
      new Promise<"waiting">((resolve) => {
        heartbeat = setTimeout(() => resolve("waiting"), HEARTBEAT_MS);
      }),
    ]);
    if (started === undefined) {
      stop(first);
      return closingResponse();
    }
    isWaiting = started === "waiting";
  } catch (error) {
    const wasAborted = signal.aborted;
    stop();
    return wasAborted && isAbortError(error)
      ? closingResponse()
      : toErrorResponse(error);
  } finally {
    clearTimeout(heartbeat);
  }

  const encoder = new TextEncoder();
  let pending: Promise<Chunk> | undefined = first;
  let isClosed = false;

  const body = new ReadableStream<Uint8Array>(
    {
      start(stream) {
        const cutOff = () => {
          if (!isClosed) {
            isClosed = true;
            stream.close();
            stop(pending);
          }
        };
        if (signal.aborted) {
          cutOff();
          return;
        }
        signal.addEventListener("abort", cutOff, { once: true });
        if (isWaiting) {
          stream.enqueue(encoder.encode(PING));
        }
      },
      async pull(stream) {
        const send = (text: string) => stream.enqueue(encoder.encode(text));
        const end = () => {
          isClosed = true;
          stream.close();
          stop();
        };
        pending ??= inRequestContext(nextChunk);
        const pings = setInterval(() => send(PING), HEARTBEAT_MS);
        try {
          const chunk = await Promise.race([pending, aborted]);
          if (chunk === undefined || isClosed) {
            return;
          }
          pending = undefined;
          send(chunk.text);
          if (chunk.isLast) {
            end();
          }
        } catch (error) {
          if (isClosed) {
            return;
          }
          pending = undefined;
          const response = await inRequestContext(toErrorResponse, error);
          const envelope = (await response.json()) as object;
          if (!isClosed) {
            send(
              formatEvent(ERROR_EVENT, {
                status: response.status,
                ...envelope,
              }),
            );
            end();
          }
        } finally {
          clearInterval(pings);
        }
      },
      cancel() {
        isClosed = true;
        stop(pending);
      },
    },
    // Nothing is taken from the handler before the client can receive it.
    { highWaterMark: 0 },
  );

  return new Response(body, { headers: STREAM_HEADERS });
}

/** For a stream that ends before its first event; a client that left never sees it. */
function closingResponse(): Response {
  return createApiJsonErrorResponse(503, {
    code: "SERVER_CLOSING",
    message: "The server is shutting down.",
  });
}
