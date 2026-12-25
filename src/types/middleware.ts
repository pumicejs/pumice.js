import type { Context } from "hono";
import type {
  ApplyContextRefinementRules,
  ContextRefinementRule,
} from "./plugin.js";
import type {
  RouteThrowsSchema,
  Simplify,
  TypedRouteErrorFactory,
} from "./schema.js";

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
 * Matches the route handler context at the level of plugin-contributed
 * extensions (e.g. `c.auth`) and refinements based on the server's default
 * route config (e.g. `c.auth.data` becoming non-undefined when
 * `authentication.required === true` is the default). Per-route config
 * overrides are not yet applied at this layer.
 *
 * `c.error` takes the statuses, codes and data declared via `.throws(...)`, or
 * any 4xx when the middleware declares none.
 */
export type MiddlewareHandlerContext<
  TBaseContext extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = Simplify<
  Omit<Context, "json" | "body" | "error"> & {
    error: TypedRouteErrorFactory<TThrowsSchema>;
  } & TBaseContext &
    ApplyContextRefinementRules<TContextRefinementRules, TDefaultRouteConfig>
>;

/**
 * Middleware handler. Returning a `Response` (or resolving to one) short-
 * circuits the request; otherwise call `next()` to continue the chain.
 *
 * `(c, next) => next()` is a no-op passthrough.
 */
export type MiddlewareHandler<
  TBaseContext extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = (
  c: MiddlewareHandlerContext<
    TBaseContext,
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
  TBaseContext extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> = {
  handle: MiddlewareHandler<
    TBaseContext,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;
  description?: string;
  /** What the handler may throw; added to every route it runs for. */
  throws?: TThrowsSchema;
  /** Absolute path of the middleware file this definition came from. */
  sourceFilePath?: string;
};

/**
 * Widest-type alias used when storing middlewares in shared collections where
 * the caller's generic parameters have been erased.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyMiddlewareDefinition = MiddlewareDefinition<any, any, any, any>;

export type MiddlewareRegistration = (
  definition: AnyMiddlewareDefinition,
) => void;
