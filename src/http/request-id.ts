import type { Context } from "hono";

/** The header a request ID arrives in and leaves with. */
export const REQUEST_ID_HEADER = "x-request-id";

/** Puts the request's ID on the context, as `c.requestId`. */
export function setRequestId(context: Context, requestId: string): void {
  Object.assign(context, { requestId });
}

/** The request's ID, or `undefined` when nothing gave it one. */
function requestIdOf(context: Context): string | undefined {
  return "requestId" in context && typeof context.requestId === "string"
    ? context.requestId
    : undefined;
}

/** ` request_id=…` for the end of a log line, or nothing without an ID. */
export function requestIdLogSuffix(context: Context): string {
  const requestId = requestIdOf(context);
  return requestId === undefined ? "" : ` request_id=${requestId}`;
}
