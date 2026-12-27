import { routePath } from "hono/route";
import type { RatelimitAlgorithmName } from "./algorithms.js";
import type {
  RatelimitContext,
  RatelimitRule,
  RatelimitScopeExpression,
  RatelimitScopePart,
} from "./types.js";

/**
 * How the `"user"` and `"ip"` scope parts find their value, from the plugin's
 * options or their defaults.
 */
export type ScopeResolverOptions<TContext extends object> = {
  /** The user's ID, or `undefined` for an anonymous request. */
  userId: (
    context: RatelimitContext<TContext>,
  ) => string | undefined | Promise<string | undefined>;
  /** The client's address, or `undefined` when it isn't known. */
  clientIp: (context: RatelimitContext<TContext>) => string | undefined;
};

const DEFAULT_SCOPE: readonly RatelimitScopePart[] = ["ip", "route"];

/** The key part of a scope part that has no value: every such request shares it. */
const ANONYMOUS = "anon";

async function resolveScopePart<TContext extends object>(
  context: RatelimitContext<TContext>,
  part: RatelimitScopePart,
  options: ScopeResolverOptions<TContext>,
): Promise<string | undefined> {
  switch (part) {
    case "ip": {
      const address = options.clientIp(context);
      return address ? `ip:${address}` : undefined;
    }
    case "user": {
      const userId = await options.userId(context);
      return userId ? `user:${userId}` : undefined;
    }
    case "route":
      return `route:${routePath(context)}`;
    case "global":
      return "global";
  }
}

/**
 * Stable, sorted serialization of the path params Hono matched.
 *
 * The hook runs before validation, so `c.params` doesn't exist yet; the raw
 * strings are enough for a key.
 */
function serializeParams(
  context: RatelimitContext<object>,
  respect: boolean | string[],
): string {
  if (respect === false) return "";
  const raw = context.req.param();
  const keys = Object.keys(raw).sort();
  const filtered = Array.isArray(respect)
    ? keys.filter((key) => respect.includes(key))
    : keys;
  return filtered
    .map((key) => `${key}=${encodeURIComponent(raw[key] ?? "")}`)
    .join("&");
}

/**
 * Resolves a {@link RatelimitScopeExpression} against a request.
 *
 * Returns the bucket key (without the rule name suffix) — the caller
 * appends rule-specific qualifiers.
 */
export async function resolveScopeKey<TContext extends object>(
  context: RatelimitContext<TContext>,
  scope: RatelimitScopeExpression<TContext> | undefined,
  options: ScopeResolverOptions<TContext>,
): Promise<string> {
  if (typeof scope === "function") {
    return scope(context);
  }

  if (typeof scope === "object" && !Array.isArray(scope)) {
    const primary = await resolveScopePart(context, scope.by, options);
    if (primary !== undefined) return primary;
    if (scope.fallback) {
      const fallback = await resolveScopePart(context, scope.fallback, options);
      if (fallback !== undefined) return fallback;
    }
    return ANONYMOUS;
  }

  const parts =
    scope === undefined
      ? DEFAULT_SCOPE
      : Array.isArray(scope)
        ? scope
        : [scope];
  const resolved: string[] = [];
  for (const part of parts) {
    resolved.push(
      (await resolveScopePart(context, part, options)) ?? ANONYMOUS,
    );
  }
  return resolved.join("|");
}

/**
 * The bucket key of one rule for one request: its scope, its params, and the
 * algorithm and rule it belongs to, so neither two rules nor two algorithms
 * ever share a bucket's record.
 */
export async function buildRuleKey<TContext extends object>(
  context: RatelimitContext<TContext>,
  rule: RatelimitRule<TContext>,
  ruleIndex: number,
  algorithm: RatelimitAlgorithmName,
  options: ScopeResolverOptions<TContext>,
): Promise<string> {
  const scopeKey = await resolveScopeKey(context, rule.scope, options);
  const paramsPart = serializeParams(context, rule.respectParams ?? true);
  const ruleName = rule.name ?? `#${ruleIndex}`;
  return [scopeKey, paramsPart, `${algorithm}:${ruleName}`]
    .filter((part) => part.length > 0)
    .join("|");
}
