/**
 * Route config: merging the server's defaults, a route's own config and a
 * method's, and the settings a route runs with as a result.
 */
import { resolveBodyLimit } from "../http/body-limit.js";
import type { RouteConfig } from "../types/config.js";
import type { RouteSchema } from "../types/schema.js";
import { memoizeByObject } from "../utils/memoize.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function mergeDefined(baseValue: unknown, overrideValue: unknown): unknown {
  if (overrideValue === undefined) {
    return baseValue;
  }

  if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
    const merged: Record<string, unknown> = { ...baseValue };

    for (const [key, value] of Object.entries(overrideValue)) {
      merged[key] = mergeDefined(baseValue[key], value);
    }

    return merged;
  }

  return overrideValue;
}

/**
 * Merges route config objects by precedence:
 * method-level > route-level > server defaults.
 *
 * `undefined` values in overrides keep inherited values from lower precedence.
 */
export function mergeRouteConfig<TExtensions extends object>(
  baseConfig: RouteConfig<TExtensions> | undefined,
  overrideConfig: RouteConfig<TExtensions> | undefined,
): RouteConfig<TExtensions> {
  // Two configs of one type, merged key by key, are a config of that type.
  return mergeDefined(
    baseConfig ?? {},
    overrideConfig ?? {},
  ) as RouteConfig<TExtensions>;
}

/** What a route runs with: its merged config and the body limit that follows. */
export type RouteSettings = {
  config: RouteConfig<object>;
  /** Bytes, or `false` for no limit (`http/body-limit.ts`). */
  bodyLimit: number | false;
};

/**
 * The settings of one route under the server's defaults, worked out once for
 * each defaults object. `server.config()` replaces that object, so a route
 * registered before it follows, in the pipeline and the manifest alike.
 */
export function createRouteSettings(
  routeConfig: RouteConfig<object> | undefined,
  schema: RouteSchema | undefined,
): (defaults: RouteConfig<object>) => RouteSettings {
  return memoizeByObject((defaults: RouteConfig<object>) => {
    const config = mergeRouteConfig(defaults, routeConfig);
    return { config, bodyLimit: resolveBodyLimit(config, schema) };
  });
}
