import type { Context } from "hono";
import type {
  ExplicitRouteResponse,
  InferImplicitResponsePayload,
  InferSchemaOr,
  RouteHandlerContext,
  RouteParamsSchema,
  RouteSchema,
  RouteStreamEvent,
  RouteStreamSchema,
} from "./schema.js";
import type { RouteConfig } from "./config.js";
import type { AnyAppliedRouteProcedure } from "./procedure.js";

/** An HTTP method a route can declare; `"any"` matches every method. */
export type RouteMethod =
  "any" | "get" | "post" | "put" | "patch" | "delete" | "options";

/**
 * What a handler may return: on a `.stream()` route an async iterable of its
 * events, otherwise a value sent as a 200, a `c.response(...)`, or a raw
 * `Response` sent as it is.
 */
type RouteHandlerReturn<TSchema extends RouteSchema> =
  TSchema["stream"] extends RouteStreamSchema
    ? AsyncIterable<RouteStreamEvent<TSchema["stream"]>>
    : | InferImplicitResponsePayload<TSchema["response"]>
      | ExplicitRouteResponse<TSchema["response"]>
      | Response;

/**
 * A route method's handler, typed by its schema, params, procedures and the
 * server's plugin fields. `.handle(...)` on the route builder takes one.
 */
export type RouteHandler<
  TSchema extends RouteSchema = {},
  TParamsSchema extends RouteParamsSchema | undefined = undefined,
  TContextExtensions extends object = {},
  TParamsValue = InferSchemaOr<TParamsSchema, unknown>,
  TProcedures extends object = {},
> = (
  context: RouteHandlerContext<
    TSchema,
    TParamsValue,
    TProcedures,
    TContextExtensions
  >,
) => RouteHandlerReturn<TSchema> | Promise<RouteHandlerReturn<TSchema>>;

/**
 * A plugin's hook that runs before the route's body limit, middlewares and
 * validation; authentication and rate limiting are built on it. Returning a
 * `Response` answers the request there.
 *
 * A plugin adds one by wrapping `server.routes.addFromCurrentFile` in its
 * `apply` (see `docs/concepts/plugins.md`).
 */
export type RouteBeforeValidationHook<
  TRouteConfigExtensions extends object = {},
> = {
  /** Lower runs first; authentication runs at -1000, rate limiting at -500. */
  order?: number;
  /**
   * @param routeConfig The route's effective config, one object for all of its
   * requests: read it, don't change it.
   */
  run(
    context: Context,
    routeConfig: RouteConfig<TRouteConfigExtensions> | undefined,
  ): void | Response | Promise<void | Response>;
};

/**
 * Wraps the inner part of a route's pipeline: request validation, procedures
 * and the handler, errors already turned into their responses. It runs inside
 * the directory middlewares, so their guards have passed and what they add to
 * a response is added to the hook's too, and after the body limit, so it may
 * read the body.
 */
export type RouteAroundHook<TRouteConfigExtensions extends object = {}> = {
  /** Lower is further out. */
  order?: number;
  /**
   * @param routeConfig The route's effective config, one object for all of its
   * requests: read it, don't change it.
   * @param next Runs the rest and resolves to its response. Call it at most
   * once; a hook that doesn't answers the request itself.
   */
  run(
    context: Context,
    routeConfig: RouteConfig<TRouteConfigExtensions> | undefined,
    next: () => Promise<Response>,
  ): Promise<Response>;
};

/**
 * One method of one route, as the route builder registers it at `.handle()`.
 * Plugins see it when they wrap `server.routes.addFromCurrentFile` to add
 * their hooks.
 */
export type RouteDefinition<
  TSchema extends RouteSchema = {},
  TParamsSchema extends RouteParamsSchema | undefined = undefined,
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
> = {
  method: RouteMethod;
  handle: RouteHandler<TSchema, TParamsSchema, TContextExtensions>;
  /**
   * Optional route-level params schema declared by `.route().params(...)`.
   */
  params?: TParamsSchema | undefined;
  /**
   * Optional schema contract declared by `.schema(...)` or specialized schema methods.
   */
  schema?: TSchema | undefined;
  /**
   * Optional human-readable description from `.describe(...)`.
   */
  description?: string | undefined;
  /**
   * Optional merged runtime config (route-level + method-level).
   *
   * Method-level config takes precedence over route-level defaults.
   */
  config?: RouteConfig<TRouteConfigExtensions> | undefined;
  /**
   * Optional hooks that execute before request validation.
   *
   * Lower `order` values run first.
   * Returning a `Response` short-circuits the route pipeline.
   */
  beforeValidationHooks?: RouteBeforeValidationHook<TRouteConfigExtensions>[];
  /**
   * Optional hooks around validation, procedures and the handler.
   *
   * Lower `order` values are further out.
   */
  aroundHooks?: RouteAroundHook<TRouteConfigExtensions>[];
  /**
   * Procedures applied to this route via `route().procedure(...)`.
   *
   * Runs in declaration order after request validation and before the route
   * handler. Return values are merged into `c.procedures`. Entries whose
   * `applyOnMethods` excludes the route's method are skipped.
   */
  procedures?: AnyAppliedRouteProcedure[] | undefined;
};

/**
 * The callback the route builder hands each method's definition to at
 * `.handle()`; `server.route()` passes one that registers it for the file
 * being loaded.
 */
export type RouteRegistration<
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
> = <
  TSchema extends RouteSchema,
  TParamsSchema extends RouteParamsSchema | undefined = undefined,
>(
  definition: RouteDefinition<
    TSchema,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions
  >,
) => void;
