import type { Context } from "hono";
import type { ServerPlugin } from "../types/plugin.js";
import { REQUEST_ID_HEADER, setRequestId } from "../http/request-id.js";

/**
 * Options for {@link RequestIdPlugin}.
 */
export type RequestIdPluginOptions = {
  /**
   * Whether to keep the ID a request arrives with in `x-request-id`, so one ID
   * follows it through a gateway and several services. Defaults to `true`.
   *
   * The client can write that header: only 1 to 128 letters, digits, `.`, `_`
   * and `-` are accepted, so it can't forge log lines, and nothing should
   * decide anything by the ID. With `false` every request gets a new one.
   */
  acceptIncoming?: boolean;
  /** Creates an ID. Defaults to a random UUID. */
  generate?: () => string;
};

const SAFE_REQUEST_ID = /^[\w.-]{1,128}$/;

/**
 * Lets a browser on another origin read the ID: scripts there only see the
 * response headers CORS exposes. Does nothing for a response without CORS.
 */
function exposeToCrossOrigin(context: Context): void {
  const { headers } = context.res;
  if (!headers.has("access-control-allow-origin")) {
    return;
  }
  const exposed = (headers.get("access-control-expose-headers") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase());
  if (!exposed.includes(REQUEST_ID_HEADER)) {
    context.header("access-control-expose-headers", REQUEST_ID_HEADER, {
      append: true,
    });
  }
}

/**
 * Gives every request an ID, to find the log lines of the request behind an
 * error someone reports.
 *
 * What it adds:
 * - **Context field**: `c.requestId`, in handlers, procedures, middlewares and
 *   authenticators.
 * - **Response header**: `x-request-id` on every response, errors and 404s
 *   included, readable by browsers on the origins CORS allows.
 * - **Log lines**: `request_id=…` at the end of the framework's error lines and
 *   of `LoggerPlugin`'s. Register this plugin before `LoggerPlugin`, or its
 *   `[REQUEST]` line is written before there is an ID.
 *
 * Marked `unique: true` (id: `"pumice.js/request-id"`).
 *
 * @example
 * ```ts
 * server.use(RequestIdPlugin()).use(new LoggerPlugin());
 *
 * server.route().post().handle(async (c) => {
 *   log.info({ requestId: c.requestId }, "creating order");
 * });
 * ```
 */
export function RequestIdPlugin(
  options: RequestIdPluginOptions = {},
): ServerPlugin<{ requestId: string }> {
  const acceptIncoming = options.acceptIncoming ?? true;
  const generate = options.generate ?? (() => crypto.randomUUID());

  return {
    id: "pumice.js/request-id",
    unique: true,
    apply({ app }) {
      app.use("*", async (context, next) => {
        const incoming = acceptIncoming
          ? context.req.header(REQUEST_ID_HEADER)
          : undefined;
        const requestId =
          incoming !== undefined && SAFE_REQUEST_ID.test(incoming)
            ? incoming
            : generate();
        setRequestId(context, requestId);

        await next();

        context.header(REQUEST_ID_HEADER, requestId);
        exposeToCrossOrigin(context);
      });
    },
  };
}
