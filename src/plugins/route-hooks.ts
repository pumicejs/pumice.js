import type { ServerPluginContext } from "../types/plugin.js";
import type {
  RouteAroundHook,
  RouteBeforeValidationHook,
  RouteDefinition,
} from "../types/route.js";
import type { RouteParamsSchema, RouteSchema } from "../types/schema.js";

/**
 * Where the bundled plugins' `beforeValidation` hooks run; lower runs first.
 * Authentication comes first, so the rate limiter's callbacks can read `c.auth`.
 */
export const HOOK_ORDER = {
  authentication: -1000,
  ratelimit: -500,
} as const;

/**
 * What a plugin may read of a route as it registers. `config` is the route's
 * own, without the server's defaults, which only apply per request.
 */
export type RegisteringRoute<TConfigExtension extends object = object> = Pick<
  RouteDefinition<
    RouteSchema,
    RouteParamsSchema | undefined,
    object,
    TConfigExtension
  >,
  "method" | "description" | "schema" | "config"
>;

/**
 * The hooks a plugin adds to one route. `TConfigExtension` is the route-config
 * key the plugin contributes, which the hooks read from the route's config.
 */
export type RouteHooks<TConfigExtension extends object> = {
  beforeValidation?: RouteBeforeValidationHook<TConfigExtension>;
  around?: RouteAroundHook<TConfigExtension>;
};

/**
 * Adds a plugin's hooks to every route registered from a route file after
 * this call, which is every discovered route when it runs in `apply()`.
 *
 * `hooksFor` runs once per route, as it registers, so it can also check the
 * route and throw to stop the server from loading.
 *
 * It wraps `server.routes.addFromCurrentFile`, the seam the core has today, so
 * a route added with `server.routes.add()` gets no hooks. A hook registry in
 * `RouteManager` replaces this body, not its callers
 * (docs/development/roadmap.md, "Plugins hook in by monkeypatching").
 *
 * @example
 * ```ts
 * apply({ server }) {
 *   addRouteHooks<{ audit?: boolean }>(server, () => ({
 *     beforeValidation: {
 *       run: (c, config) => { if (config?.audit) record(c.req.path); },
 *     },
 *   }));
 * }
 * ```
 */
export function addRouteHooks<TConfigExtension extends object>(
  server: ServerPluginContext["server"],
  hooksFor: (
    route: RegisteringRoute<TConfigExtension>,
  ) => RouteHooks<TConfigExtension>,
): void {
  // Every route's config type includes the plugin's key: `Server.use()` merged
  // it into the server's route config, which each route's config extends.
  const hooksForRoute = hooksFor as (
    route: RegisteringRoute,
  ) => RouteHooks<object>;
  const { routes } = server;
  const addFromCurrentFile = routes.addFromCurrentFile.bind(routes);

  routes.addFromCurrentFile = (definition) => {
    const { beforeValidation, around } = hooksForRoute(definition);
    return addFromCurrentFile({
      ...definition,
      beforeValidationHooks: [
        ...(definition.beforeValidationHooks ?? []),
        ...(beforeValidation ? [beforeValidation] : []),
      ],
      aroundHooks: [
        ...(definition.aroundHooks ?? []),
        ...(around ? [around] : []),
      ],
    });
  };
}
