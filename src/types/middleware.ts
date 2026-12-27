import type { Context } from "hono";
import type { ContextRefinementRule, ServerContextFields } from "./plugin.js";
import type { RouteThrowsSchema, TypedRouteErrorFactory } from "./schema.js";
import type { Simplify } from "../utils/types.js";

/**
 * Continuation passed to a middleware handler. Calling it runs the remainder
 * of the middleware chain plus the route pipeline (validation, procedures,
 * handler). The resolved value is the final `Response`.
 *
 * Not calling `next()` short-circuits the route — middleware must then return
 * a `Response` itself.
 */
export type MiddlewareNext = () => Promise<Response>;

/**
 * Context seen by middleware handlers.
 *
 * Hono's `Context`, so `c` can be passed to Hono helpers such as
 * `getCookie(c)` and to app functions typed `(c: Context)`, with the
 * plugin-contributed extensions (e.g. `c.auth`) and the refinements of the
 * server's default route config (e.g. `c.auth.data` non-undefined when
 * `authentication.required === true` is the default). A route's own config
 * isn't applied at this layer, since one middleware runs for many routes.
 *
 * `c.error` takes the statuses, codes and data declared via `.throws(...)`, or
 * any 4xx when the middleware declares none. `c.json` and `c.body` are typed
 * `never`: they would send a raw body past the envelope; throw `c.error(...)`
 * or return a `Response` instead.
 */
export type MiddlewareHandlerContext<
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = Context &
  Simplify<
    {
      json: never;
      body: never;
      error: TypedRouteErrorFactory<TThrowsSchema>;
    } & ServerContextFields<
      TContextExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig
    >
  >;

/**
 * Middleware handler. Returning a `Response` (or resolving to one) short-
 * circuits the request; otherwise call `next()` to continue the chain.
 *
 * `(c, next) => next()` is a no-op passthrough.
 */
export type MiddlewareHandler<
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = (
  c: MiddlewareHandlerContext<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >,
  next: MiddlewareNext,
) => Response | void | Promise<Response | void>;

/**
 * Runtime shape of a registered middleware. Produced by the middleware builder
 * and attached to routes by directory scope at registration time.
 */
export type MiddlewareDefinition<
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = {
  handle: MiddlewareHandler<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;
  description?: string | undefined;
  /** What the handler may throw; added to every route it runs for. */
  throws?: TThrowsSchema | undefined;
  /** Absolute path of the middleware file this definition came from. */
  sourceFilePath?: string;
};

/**
 * Widest-type alias used when storing middlewares in shared collections where
 * the caller's generic parameters have been erased.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the handler's context is contravariant: only `any` takes every middleware
export type AnyMiddlewareDefinition = MiddlewareDefinition<any, any, any, any>;

/**
 * The callback the middleware builder hands its definition to at
 * `.handle()`; `server.middleware()` passes one that scopes it to the
 * directory of the file being loaded.
 */
export type MiddlewareRegistration = (
  definition: AnyMiddlewareDefinition,
) => void;
