import type { Simplify } from "../utils/types.js";

/**
 * Per-route config the framework itself reads, available on every server.
 */
export type CoreRouteConfig = {
  /**
   * Largest request body the route accepts, in bytes; `false` turns the check
   * off (for a route that streams `c.req.raw.body` itself).
   *
   * Defaults to 1 MiB. A route with `.file()` / `.files()` defaults to its
   * declared size limit plus room for the other form fields, when that is
   * larger. Checked before the body is parsed, on `Content-Length` and on the
   * bytes as they stream in; too large → 413 `PAYLOAD_TOO_LARGE`.
   */
  bodyLimit?: number | false;
};

/**
 * Route-config keys that only act on methods that write (POST, PUT, PATCH,
 * DELETE and `any`), each with what the compiler says when a GET or OPTIONS
 * method's own `.config()` turns one on. A route-level or server-wide value
 * covers every method, so only the method stage checks it.
 *
 * Empty here: a plugin whose key ignores reads adds it with a module
 * augmentation of this file, as the idempotency plugin does.
 */
// An interface, not a type alias: module augmentation can only merge into one.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- filled by augmentation
export interface WriteOnlyRouteConfigKeys {}

/**
 * Per-route config consumed by runtime middleware/policies: the framework's
 * own keys ({@link CoreRouteConfig}) plus whatever plugins add through
 * `ServerBuilder.use(...)`.
 */
export type RouteConfig<TRouteConfigExtensions extends object = {}> = Partial<
  Simplify<CoreRouteConfig & TRouteConfigExtensions>
>;

/**
 * Server-wide defaults.
 */
export type ServerConfig<TRouteConfigExtensions extends object = {}> = {
  routes?: RouteConfig<TRouteConfigExtensions>;
};
