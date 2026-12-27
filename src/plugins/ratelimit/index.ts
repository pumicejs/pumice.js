import type { Context } from "hono";
import type {
  RatelimitConsumeResult,
  RatelimitContext,
  RatelimitLimitReachedInfo,
  RatelimitRouteConfigExtension,
  RatelimitRule,
  RatelimitState,
  RatelimitStore,
  RatelimitingHelpers,
  RatelimitingRuleHelpers,
  RouteRatelimitConfig,
} from "./types.js";
import type { ServerPlugin } from "../../types/plugin.js";
import {
  DEFAULT_RATELIMIT_ALGORITHM,
  RATELIMIT_ALGORITHMS,
  type RatelimitAlgorithm,
  type RatelimitAlgorithmName,
} from "./algorithms.js";
import { InMemoryRatelimitStore } from "./store.js";
import { buildRuleKey, type ScopeResolverOptions } from "./scope.js";
import { defaultUserId } from "../user-id.js";
import { addRouteHooks, HOOK_ORDER } from "../route-hooks.js";
import { createApiJsonErrorResponse } from "../../http/json-envelope.js";
import { resolveClientIp, type TrustProxy } from "../../utils/client-ip.js";

/**
 * Options for {@link RatelimitPlugin}.
 *
 * @typeParam TContext What the plugins that run before the limiter put on the
 * context, for its callbacks to read (see {@link RatelimitContext}).
 */
export type RatelimitPluginOptions<TContext extends object = {}> = {
  /**
   * Persistence layer for buckets. Defaults to an in-memory store; use
   * a Redis-backed implementation for multi-instance deployments.
   */
  store?: RatelimitStore;
  /**
   * Default algorithm when a rule does not specify one. Defaults to
   * `"fixed-window"`.
   */
  defaultAlgorithm?: RatelimitAlgorithmName;
  /**
   * Which `X-Forwarded-For` entries the `"ip"` scope part believes. Default
   * `false`: none, the socket's peer address is the client. Set it to the
   * number of reverse proxies you run in front of the server (usually `1`).
   * See {@link TrustProxy}.
   */
  trustProxy?: TrustProxy;
  /**
   * Custom client-IP resolver for the `"ip"` scope part, replacing the
   * socket address / `trustProxy` logic (e.g. to read `cf-connecting-ip`
   * behind Cloudflare). Return `undefined` when unknown: such requests share
   * one `"anon"` bucket, as do requests without a socket (`server.fetch()`).
   */
  clientIp?: (context: RatelimitContext<TContext>) => string | undefined;
  /**
   * Custom user-ID extractor, used by the `"user"` scope part. The
   * default reads `c.auth?.data?.user?.id`.
   */
  userId?: (
    context: RatelimitContext<TContext>,
  ) => string | undefined | Promise<string | undefined>;
  /**
   * Order of the plugin's pre-validation hook. Lower runs earlier.
   *
   * Default: `-500` — after `AuthenticationPlugin` (which uses `-1000`)
   * so dynamic `limit` / `scope` callbacks can read `c.auth`.
   */
  hookOrder?: number;
  /**
   * Which response headers to emit, on every response of a rate-limited
   * route: successes, errors and the 429.
   *
   * - `"standard"` (default): `RateLimit-Limit`, `RateLimit-Remaining`,
   *   `RateLimit-Reset` (RFC draft, seconds-since-epoch).
   * - `"legacy"`: `X-RateLimit-Limit`, `X-RateLimit-Remaining`,
   *   `X-RateLimit-Reset`.
   * - `"both"`: emit both sets.
   * - `false`: emit no informational headers (still emits `Retry-After`
   *   on 429).
   */
  headers?: RatelimitHeaders;
  /**
   * Override the rejection response shape. Defaults to a 429 JSON
   * envelope with code `"RATE_LIMITED"`, or `"RATE_LIMIT_BLOCKED"` while a
   * bucket is blocked. A `Retry-After` header is added when it has none.
   */
  onLimitReached?: (
    context: RatelimitContext<TContext>,
    info: RatelimitLimitReachedInfo<TContext>,
  ) => Response | Promise<Response>;
};

type RatelimitHeaders = "standard" | "legacy" | "both" | false;

/** What every rule of the plugin resolves against. */
type RuleSettings<TContext extends object> = {
  store: RatelimitStore;
  defaultAlgorithm: RatelimitAlgorithmName;
  scope: ScopeResolverOptions<TContext>;
};

/**
 * One rule, resolved for one request: its numbers worked out and checked, and
 * its bucket's key. Built once per request and shared by the hook and the
 * `c.ratelimiting` helpers.
 */
type RuleRuntime<TContext extends object> = {
  rule: RatelimitRule<TContext>;
  key: string;
  algorithm: RatelimitAlgorithm;
  store: RatelimitStore;
  limit: number;
  timeframeMs: number;
  burst: number | undefined;
  cost: number;
};

/** A rule's answer for one request. */
type RuleEvaluation = {
  allowed: boolean;
  /** Refused because the bucket is blocked, not because it ran out. */
  blocked: boolean;
  state: RatelimitState;
  retryAfterMs: number;
};

/** What the helpers report on a route without rules: nothing limits it. */
const NOOP_STATE: RatelimitState = {
  limit: Number.POSITIVE_INFINITY,
  remaining: Number.POSITIVE_INFINITY,
  resetAt: 0,
};

const NOOP_CONSUME_RESULT: RatelimitConsumeResult = {
  ...NOOP_STATE,
  allowed: true,
  retryAfterMs: 0,
};

async function resolveDynamic<TContext extends object>(
  value:
    | number
    | ((context: RatelimitContext<TContext>) => number | Promise<number>),
  context: RatelimitContext<TContext>,
): Promise<number> {
  return typeof value === "function" ? value(context) : value;
}

/**
 * A resolved number, refused when it would switch the limit off or make no
 * sense. A request must not go unlimited because a callback returned `NaN`.
 */
function checkRuleNumber(
  field: "limit" | "timeframe" | "cost" | "burst",
  value: number,
  ruleName: string,
): number {
  const valid =
    Number.isFinite(value) &&
    (field === "timeframe" ? value > 0 : field === "cost" ? value >= 0 : true);
  if (!valid) {
    const requirement =
      field === "timeframe"
        ? "a finite number above 0"
        : field === "cost"
          ? "a finite number, 0 or more"
          : "a finite number";
    throw new RangeError(
      `RatelimitPlugin: rule ${ruleName} resolved \`${field}\` to ${value}; it must be ${requirement}.`,
    );
  }
  return value;
}

function activeRules<TContext extends object>(
  config: RouteRatelimitConfig<TContext> | undefined,
): RatelimitRule<TContext>[] {
  if (!config) return [];
  if ("rules" in config) {
    return config.disabled ? [] : config.rules.filter((rule) => !rule.disabled);
  }
  return config.disabled ? [] : [config];
}

/**
 * Resolves one rule for a request: its numbers, its algorithm and its bucket.
 * `undefined` when its `skip` predicate says so.
 */
async function buildRuleRuntime<TContext extends object>(
  context: RatelimitContext<TContext>,
  rule: RatelimitRule<TContext>,
  ruleIndex: number,
  settings: RuleSettings<TContext>,
): Promise<RuleRuntime<TContext> | undefined> {
  if (rule.skip && (await rule.skip(context))) return undefined;

  const ruleName = rule.name === undefined ? `#${ruleIndex}` : `"${rule.name}"`;
  const algorithmName = rule.algorithm ?? settings.defaultAlgorithm;
  const resolve = async (
    field: "limit" | "timeframe" | "cost" | "burst",
    value: RatelimitRule<TContext>["limit"],
  ) => checkRuleNumber(field, await resolveDynamic(value, context), ruleName);

  return {
    rule,
    key: await buildRuleKey(
      context,
      rule,
      ruleIndex,
      algorithmName,
      settings.scope,
    ),
    algorithm: RATELIMIT_ALGORITHMS[algorithmName],
    store: settings.store,
    limit: await resolve("limit", rule.limit),
    timeframeMs: await resolve("timeframe", rule.timeframe),
    burst:
      rule.algorithm === "token-bucket" && rule.burst !== undefined
        ? await resolve("burst", rule.burst)
        : undefined,
    cost: rule.cost === undefined ? 1 : await resolve("cost", rule.cost),
  };
}

/**
 * Evaluates a single rule against its current store record.
 *
 * `consumeOverride` controls whether mutation occurs:
 * - `undefined`: respects `rule.manual` (manual rules don't auto-consume)
 * - `true`/`false`: forces mutate-or-not (used by helpers)
 */
async function evaluateRule<TContext extends object>(
  runtime: RuleRuntime<TContext>,
  options: { consumeOverride?: boolean; costOverride?: number },
): Promise<RuleEvaluation> {
  const now = Date.now();
  const record = await runtime.store.get(runtime.key);

  if (record?.blockedUntil && record.blockedUntil > now) {
    return {
      allowed: false,
      blocked: true,
      state: {
        limit: runtime.limit,
        remaining: 0,
        resetAt: record.blockedUntil,
      },
      retryAfterMs: record.blockedUntil - now,
    };
  }

  if (runtime.limit <= 0) {
    // Nothing is ever admitted, so there is no count to keep.
    return {
      allowed: false,
      blocked: false,
      state: { limit: 0, remaining: 0, resetAt: now + runtime.timeframeMs },
      retryAfterMs: runtime.timeframeMs,
    };
  }

  const consume = options.consumeOverride ?? !runtime.rule.manual;
  const evaluation = runtime.algorithm.evaluate({
    record,
    limit: runtime.limit,
    timeframeMs: runtime.timeframeMs,
    burst: runtime.burst,
    cost: options.costOverride ?? runtime.cost,
    now,
    consume,
  });

  // A check that finds no bucket still writes the one it started, so its
  // window begins now rather than at the first consume.
  if (consume || record === undefined) {
    await runtime.store.set(runtime.key, evaluation.newRecord);
  }

  return {
    allowed: evaluation.allowed,
    blocked: false,
    state: {
      limit: evaluation.limit,
      remaining: evaluation.remaining,
      resetAt: evaluation.resetAt,
    },
    retryAfterMs: evaluation.retryAfterMs,
  };
}

/**
 * Given a list of states, returns the most restrictive (lowest
 * remaining; ties broken by earliest reset).
 */
function pickMostRestrictive(states: RatelimitState[]): RatelimitState {
  let tightest: RatelimitState | undefined;
  for (const state of states) {
    if (
      tightest === undefined ||
      state.remaining < tightest.remaining ||
      (state.remaining === tightest.remaining &&
        state.resetAt < tightest.resetAt)
    ) {
      tightest = state;
    }
  }
  return tightest ?? NOOP_STATE;
}

/** `Retry-After` in whole seconds, at least 1 so a client doesn't retry at once. */
function retryAfterSeconds(retryAfterMs: number): string {
  return String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
}

function setRatelimitHeaders(
  context: Context,
  state: RatelimitState,
  mode: Exclude<RatelimitHeaders, false>,
): void {
  const values = {
    Limit: String(Math.floor(state.limit)),
    Remaining: String(Math.floor(state.remaining)),
    Reset: String(Math.ceil(state.resetAt / 1000)),
  };
  const prefixes =
    mode === "both"
      ? ["RateLimit-", "X-RateLimit-"]
      : [mode === "standard" ? "RateLimit-" : "X-RateLimit-"];
  for (const prefix of prefixes) {
    for (const [name, value] of Object.entries(values)) {
      context.header(`${prefix}${name}`, value);
    }
  }
}

function defaultLimitReachedResponse(blocked: boolean): Response {
  return createApiJsonErrorResponse(429, {
    code: blocked ? "RATE_LIMIT_BLOCKED" : "RATE_LIMITED",
    message: blocked
      ? "This client has been temporarily blocked. Please try again later."
      : "Too many requests. Please slow down and try again.",
  });
}

/**
 * The helpers for the given rules: all of a route's, or the ones a name
 * selected. With none they do nothing, so a handler can call them on a route
 * without a rate limit.
 */
function buildHelpers<TContext extends object>(
  runtimes: RuleRuntime<TContext>[],
): RatelimitingRuleHelpers {
  return {
    async consume(n: number = 1) {
      if (runtimes.length === 0) return NOOP_CONSUME_RESULT;
      const states: RatelimitState[] = [];
      let firstRejection: RuleEvaluation | undefined;

      for (const runtime of runtimes) {
        const evaluation = await evaluateRule(runtime, {
          consumeOverride: true,
          costOverride: runtime.cost * n,
        });
        states.push(evaluation.state);
        if (!evaluation.allowed) {
          firstRejection ??= evaluation;
        }
      }

      if (firstRejection) {
        return {
          ...firstRejection.state,
          allowed: false,
          retryAfterMs: firstRejection.retryAfterMs,
        };
      }
      return { ...pickMostRestrictive(states), allowed: true, retryAfterMs: 0 };
    },

    async block(durationMs: number) {
      const blockedUntil = Date.now() + Math.max(0, durationMs);
      for (const runtime of runtimes) {
        const existing = (await runtime.store.get(runtime.key)) ?? {
          data: undefined,
          expiresAt: blockedUntil,
        };
        await runtime.store.set(runtime.key, {
          ...existing,
          blockedUntil,
          expiresAt: Math.max(existing.expiresAt, blockedUntil),
        });
      }
    },

    async reset() {
      for (const runtime of runtimes) {
        await runtime.store.delete(runtime.key);
      }
    },

    async peek() {
      if (runtimes.length === 0) return NOOP_STATE;
      const states: RatelimitState[] = [];
      for (const runtime of runtimes) {
        const evaluation = await evaluateRule(runtime, {
          consumeOverride: false,
          costOverride: 0,
        });
        states.push(evaluation.state);
      }
      return pickMostRestrictive(states);
    },
  };
}

/**
 * `c.ratelimiting`: the helpers for every rule of the route, callable with a
 * rule's name for the helpers of that rule alone.
 */
function createRatelimitingHelpers<TContext extends object>(
  runtimes: RuleRuntime<TContext>[],
): RatelimitingHelpers {
  return Object.assign(
    (name: string) =>
      buildHelpers(runtimes.filter((runtime) => runtime.rule.name === name)),
    buildHelpers(runtimes),
  );
}

/**
 * Adds configurable request ratelimiting with pluggable algorithms, scopes,
 * and runtime helpers.
 *
 * What it adds:
 * - **Route-config key**: `ratelimit` accepting a single rule, a `{ rules: [...] }`
 *   array (stack multiple rules — 429 if any one is exceeded), or `false` to
 *   disable for a specific route.
 * - **Context field**: `c.ratelimiting` — runtime helpers for `consume()`,
 *   `block()`, `reset()`, `peek()`. Call as a function with a rule name to
 *   target one rule (`c.ratelimiting("login-burst").reset()`).
 * - **Pre-validation hook** (default order `-500`, after auth's `-1000` so
 *   dynamic limits / scopes can read `c.auth`) that:
 *   1. Resolves dynamic `limit` / `timeframe` / `cost` values per request.
 *      A limit of 0 or less refuses the request; a number that isn't finite,
 *      a `timeframe` of 0 or less and a negative `cost` fail it with a 500.
 *   2. Builds the bucket key from the configured scope.
 *   3. For non-`manual` rules, consumes a token; if any rule exceeds, returns
 *      a 429 response (overridable via `onLimitReached`).
 * - **Response headers**: `RateLimit-*` (and / or legacy `X-RateLimit-*`) on
 *   every response of a limited route, errors and the 429 included, set by
 *   an app-level middleware once the response is final.
 *
 * Algorithms: `fixed-window` (default), `sliding-window`, `token-bucket`,
 * `leaky-bucket` — see {@link RatelimitRule}.
 *
 * Persistence: defaults to {@link InMemoryRatelimitStore}. For multi-instance
 * deployments, supply a Redis-backed (or similar) {@link RatelimitStore}.
 *
 * Marked `unique: true` (id: `"pumice.js/ratelimit"`) — registering twice
 * throws.
 *
 * @typeParam TContext What the plugins registered before put on the context,
 * so callbacks can read it: `RatelimitPlugin<{ auth: AuthState<User> }>()`.
 * Defaults to none: callbacks then get Hono's `Context`.
 *
 * @example
 * ```ts
 * server.use(RatelimitPlugin());
 *
 * // Global defaults: 100 req/min per IP for every route
 * server.config({ routes: { ratelimit: { limit: 100, timeframe: 60_000 } } });
 *
 * // Tighter, per-user limits with a burst allowance
 * server.route().post().config({
 *   ratelimit: {
 *     scope: ["user", "route"],
 *     algorithm: "token-bucket",
 *     limit: 60,
 *     timeframe: 60_000,
 *     burst: 10,
 *   },
 * }).handle(...);
 *
 * // Manual mode — only count failures (login throttling)
 * server.route().post().config({
 *   ratelimit: { scope: "ip", limit: 5, timeframe: 60_000, manual: true },
 * }).handle(async (c) => {
 *   if (!await checkPassword(c.body)) {
 *     await c.ratelimiting.consume();
 *     throw c.error({ status: 401, code: "INVALID_CREDENTIALS" });
 *   }
 *   await c.ratelimiting.reset();
 *   return signIn(c.body);
 * });
 * ```
 */
export function RatelimitPlugin<TContext extends object = {}>(
  options: RatelimitPluginOptions<TContext> = {},
): ServerPlugin<
  { ratelimiting: RatelimitingHelpers },
  RatelimitRouteConfigExtension<TContext>
> {
  const settings: RuleSettings<TContext> = {
    store: options.store ?? new InMemoryRatelimitStore(),
    defaultAlgorithm: options.defaultAlgorithm ?? DEFAULT_RATELIMIT_ALGORITHM,
    scope: {
      userId: options.userId ?? defaultUserId,
      clientIp:
        options.clientIp ??
        ((context) => resolveClientIp(context, options.trustProxy)),
    },
  };
  const headersMode = options.headers ?? "standard";
  const { onLimitReached } = options;
  /** The state each response reports, from the rule that decided it. */
  const reported = new WeakMap<Context, RatelimitState>();

  const rejection = async (
    context: RatelimitContext<TContext>,
    runtime: RuleRuntime<TContext>,
    evaluation: RuleEvaluation,
  ): Promise<Response> => {
    const response = onLimitReached
      ? await onLimitReached(context, {
          rule: runtime.rule,
          key: runtime.key,
          state: evaluation.state,
          retryAfterMs: evaluation.retryAfterMs,
          blocked: evaluation.blocked,
        })
      : defaultLimitReachedResponse(evaluation.blocked);
    if (!response.headers.has("Retry-After")) {
      response.headers.set(
        "Retry-After",
        retryAfterSeconds(evaluation.retryAfterMs),
      );
    }
    return response;
  };

  return {
    id: "pumice.js/ratelimit",
    unique: true,
    apply({ server, app }) {
      if (headersMode !== false) {
        // Here rather than in the hook, so the headers reach every response
        // the route sends: a validation error, a middleware's, the 429.
        app.use("*", async (context, next) => {
          await next();
          const state = reported.get(context);
          if (state) {
            setRatelimitHeaders(context, state, headersMode);
          }
        });
      }

      addRouteHooks<RatelimitRouteConfigExtension<TContext>>(server, () => ({
        beforeValidation: {
          order: options.hookOrder ?? HOOK_ORDER.ratelimit,
          run: async (hookContext, routeConfig) => {
            // The plugins registered before have set up what TContext says:
            // their hooks run earlier, their middleware around the route.
            const context = hookContext as RatelimitContext<TContext>;
            const rules = activeRules(routeConfig?.ratelimit);

            const runtimes: RuleRuntime<TContext>[] = [];
            for (const [index, rule] of rules.entries()) {
              const runtime = await buildRuleRuntime(
                context,
                rule,
                index,
                settings,
              );
              if (runtime) runtimes.push(runtime);
            }
            Object.assign(context, {
              ratelimiting: createRatelimitingHelpers(runtimes),
            });

            if (runtimes.length === 0) return undefined;

            const states: RatelimitState[] = [];
            for (const runtime of runtimes) {
              const evaluation = await evaluateRule(runtime, {});
              if (!evaluation.allowed) {
                reported.set(context, evaluation.state);
                return rejection(context, runtime, evaluation);
              }
              states.push(evaluation.state);
            }
            reported.set(context, pickMostRestrictive(states));
            return undefined;
          },
        },
      }));
    },
  };
}

/**
 * Re-export of the bundled in-memory store implementation so users can
 * compose it (e.g., wrap with logging) without reaching into internals.
 */
export { InMemoryRatelimitStore } from "./store.js";
