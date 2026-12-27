import type { ServerPlugin, ServerPluginContext } from "../types/plugin.js";
import { requestIdLogSuffix } from "../http/request-id.js";
import { resolveClientIp, type TrustProxy } from "../utils/client-ip.js";

type LoggerLike = Pick<Console, "info" | "error">;

/**
 * Options for {@link LoggerPlugin}.
 */
export type LoggerPluginOptions = {
  /**
   * Custom logger implementation. Must implement `info` and `error`.
   *
   * Useful for piping into pino, winston, or a structured-log destination.
   * Defaults to the global `console`.
   */
  logger?: LoggerLike;
  /**
   * Whether to emit a `[REQUEST]` line when the request starts.
   *
   * Disable to halve log volume in environments that only need response logs.
   * Defaults to `true`.
   */
  logRequestStart?: boolean;
  /**
   * Whether to emit a `[RESPONSE]` line when the response is finished.
   *
   * Defaults to `true`.
   */
  logResponseEnd?: boolean;
  /**
   * Which `X-Forwarded-For` entries to believe for the logged `ip=`. Default
   * `false`: the socket's peer address. Same meaning as the rate limiter's
   * option (see {@link TrustProxy}).
   */
  trustProxy?: TrustProxy;
};

/**
 * Logs each request / response lifecycle with method, path, status, duration,
 * client IP, and user-agent.
 *
 * Mounts as a Hono middleware at `*`, so it observes every request — including
 * 404s and errors.
 *
 * Log lines (single line per event):
 * - `[REQUEST] METHOD /path ip=... ua="..."`
 * - `[RESPONSE] METHOD /path status=... duration_ms=... content_length=...`
 * - `[RESPONSE] METHOD /path status=... duration_ms=... error=true`, through
 *   `logger.error`, for an error that escaped a route's own error handling
 *   (a plugin's endpoint or app-level middleware that threw). An error in a
 *   route's hooks, middlewares, procedures or handler is answered by the
 *   framework, which logs each 500 with the stage that failed
 *   (`[RouteError]`, `[HookError]`, ...), so its line is the ordinary one
 *   with its status.
 *
 * With `RequestIdPlugin` registered first, all of them end in `request_id=...`.
 *
 * The `ip=` is the socket's peer address, or, with `trustProxy`, the client
 * address the proxies you run wrote into `X-Forwarded-For`; `unknown` without
 * either (as with `server.fetch()`).
 *
 * @example
 * ```ts
 * // default: log both request and response with the global console
 * server.use(new LoggerPlugin());
 *
 * // pipe into a structured logger; only log response lines
 * server.use(new LoggerPlugin({
 *   logger: { info: pino.info.bind(pino), error: pino.error.bind(pino) },
 *   logRequestStart: false,
 * }));
 * ```
 */
export class LoggerPlugin implements ServerPlugin {
  public constructor(private readonly options: LoggerPluginOptions = {}) {}

  public apply({ app }: ServerPluginContext): void {
    const logger = this.options.logger ?? console;
    const shouldLogStart = this.options.logRequestStart ?? true;
    const shouldLogEnd = this.options.logResponseEnd ?? true;

    app.use("*", async (context, next) => {
      const startTime = Date.now();
      const method = context.req.method;
      const path = context.req.path;
      const userAgent = context.req.header("user-agent") ?? "unknown";
      const clientIp =
        resolveClientIp(context, this.options.trustProxy) ?? "unknown";
      const responseLine = (fields: string) =>
        `[RESPONSE] ${method} ${path} ${fields}${requestIdLogSuffix(context)}`;
      const durationMs = () => Date.now() - startTime;

      if (shouldLogStart) {
        logger.info(
          `[REQUEST] ${method} ${path} ip=${clientIp} ua="${userAgent}"${requestIdLogSuffix(context)}`,
        );
      }

      try {
        await next();
      } catch (error) {
        // Hono passes on only what isn't an `Error`; the request fails with it.
        logger.error(
          responseLine(`status=500 duration_ms=${durationMs()} error=true`),
        );
        throw error;
      }

      // Hono's error handler answered an `Error` from below and left it here.
      // (Inside a route, `c.error` is the error factory, not an `Error`.)
      if (context.error instanceof Error) {
        logger.error(
          responseLine(
            `status=${context.res.status} duration_ms=${durationMs()} error=true`,
          ),
        );
        return;
      }

      if (!shouldLogEnd) {
        return;
      }

      const contentLength =
        context.res.headers.get("content-length") ?? "unknown";
      logger.info(
        responseLine(
          `status=${context.res.status} duration_ms=${durationMs()} content_length=${contentLength}`,
        ),
      );
    });
  }
}
