import { createHash, randomUUID } from "node:crypto";
import type { Context } from "hono";
import type { ServerPlugin } from "../../types/plugin.js";
import type { RouteSchema } from "../../types/schema.js";
import type { RouteDefinition } from "../../types/route.js";
import { createApiJsonErrorResponse } from "../../http/json-envelope.js";
import { requestIdLogSuffix } from "../../http/request-id.js";
import { defaultUserId } from "../user-id.js";
import { InMemoryIdempotencyStore } from "./store.js";
import type {
  IdempotencyRecord,
  IdempotencyRouteConfigExtension,
  IdempotencyStore,
  IdempotencyStoredResponse,
  RouteIdempotencyConfig,
} from "./types.js";

/**
 * Options for {@link IdempotencyPlugin}.
 */
export type IdempotencyPluginOptions = {
  /**
   * Where keys and responses are kept. Defaults to an in-memory store, which
   * only works for a single process.
   */
  store?: IdempotencyStore;
  /** How long a response is remembered, in ms. Defaults to 24 hours. */
  ttl?: number;
  /**
   * How long a running request holds its key, in ms. Defaults to 1 minute.
   *
   * It frees the key of a process that died mid-request. Set it above your
   * slowest handler: once it has passed, a retry runs a second time.
   */
  lockTimeout?: number;
  /**
   * Whose key it is, so that no user is answered with another's response.
   * Defaults to `c.auth?.data?.user?.id`. Requests without a user share one
   * set of keys.
   */
  userId?: (
    context: Context,
  ) => string | undefined | Promise<string | undefined>;
};

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LOCK_TIMEOUT_MS = 60 * 1000;

/** The methods that change something; repeating the others is harmless. */
const WRITE_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/** 1 to 255 visible ASCII characters. */
const VALID_KEY = /^[\x21-\x7e]{1,255}$/;

/** Statuses whose `Response` can't be built with a body, not even an empty one. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/** The route's settings, or `undefined` when it doesn't honor keys. */
function resolveSettings(
  config: IdempotencyRouteConfigExtension | undefined,
): RouteIdempotencyConfig | undefined {
  const idempotency = config?.idempotency;
  if (idempotency === true) {
    return {};
  }
  return idempotency === false ? undefined : idempotency;
}

/**
 * The default `userId`. An authenticated request whose user it can't name is
 * an error: sharing its keys with every other user would hand out responses.
 */
function requireUserId(context: Context): string | undefined {
  const userId = defaultUserId(context);
  const isAuthenticated =
    "auth" in context &&
    typeof context.auth === "object" &&
    context.auth !== null &&
    "authenticated" in context.auth &&
    context.auth.authenticated === true;
  if (userId === undefined && isAuthenticated) {
    throw new Error(
      "IdempotencyPlugin: the request is authenticated but c.auth.data.user.id is missing; pass the plugin's `userId` option.",
    );
  }
  return userId;
}

/** Fixed length, and no way to write one user's key as another's. */
function storeKeyOf(userId: string | undefined, key: string): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([userId ?? null, key]));
  return `idempotency:${hash.digest("hex")}`;
}

/** Hash of what the request asks for: method, path, query and body. */
async function fingerprintOf(context: Context): Promise<string> {
  const { pathname, search } = new URL(context.req.url);
  const hash = createHash("sha256");
  hash.update(JSON.stringify([context.req.method, pathname + search]));

  const body = Buffer.from(await context.req.arrayBuffer());
  const contentType = context.req.header("content-type") ?? "";
  if (contentType.toLowerCase().startsWith("multipart/")) {
    // A retry separates the same parts with a new random boundary, which is
    // the body's first line.
    const text = body.toString("latin1");
    const boundary = text.slice(0, Math.max(0, text.indexOf("\r\n")));
    hash.update(
      boundary === "" ? text : text.replaceAll(boundary, "--"),
      "latin1",
    );
  } else {
    hash.update(body);
  }
  return hash.digest("hex");
}

async function toStoredResponse(
  response: Response,
): Promise<IdempotencyStoredResponse> {
  return {
    status: response.status,
    headers: [...response.headers],
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
  };
}

function toResponse(stored: IdempotencyStoredResponse): Response {
  const body = NULL_BODY_STATUSES.has(stored.status)
    ? null
    : Buffer.from(stored.body, "base64");
  return new Response(body, { status: stored.status, headers: stored.headers });
}

function isEventStream(response: Response): boolean {
  const contentType = response.headers.get("content-type") ?? "";
  return contentType.toLowerCase().startsWith("text/event-stream");
}

/** The answer to a request whose key is taken. */
function answerRepeat(
  existing: IdempotencyRecord,
  fingerprint: string,
): Response {
  if (existing.fingerprint !== fingerprint) {
    return createApiJsonErrorResponse(422, {
      code: "IDEMPOTENCY_KEY_REUSED",
      message: "This Idempotency-Key was already used for another request.",
    });
  }
  if (!existing.response) {
    return createApiJsonErrorResponse(
      409,
      {
        code: "IDEMPOTENCY_IN_PROGRESS",
        message:
          "A request with this Idempotency-Key is still running. Try again shortly.",
      },
      { "retry-after": "1" },
    );
  }
  const response = toResponse(existing.response);
  response.headers.set("idempotency-replayed", "true");
  return response;
}

/**
 * Lets a client retry a write without it happening twice.
 *
 * The client sends a random `Idempotency-Key` per action and the same one with
 * every retry. The first request runs; a repeat gets its response back, marked
 * `Idempotency-Replayed: true`, without validation, procedures or the handler
 * running again. Hooks and directory middlewares (authentication, rate limits,
 * guards) do run for a repeat.
 *
 * What it adds:
 * - **Route-config key**: `idempotency`, `true` or `{ required?: boolean }`.
 *   Routes without it ignore the header.
 *
 * Only responses below 400 are remembered. After an error the key is free
 * again, so a retry runs: a handler that can fail halfway should do its writes
 * in one transaction. A `text/event-stream` response can't be replayed and
 * isn't remembered either.
 *
 * What the plugin answers itself:
 * - 400 `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID`
 * - 409 `IDEMPOTENCY_IN_PROGRESS`: the first request is still running
 * - 422 `IDEMPOTENCY_KEY_REUSED`: the key came with a different request before
 *
 * When the store fails, the request isn't run and gets a 500.
 *
 * Marked `unique: true` (id: `"pumice.js/idempotency"`).
 *
 * @example
 * ```ts
 * server.use(IdempotencyPlugin());
 *
 * server.route().post()
 *   .config({ idempotency: { required: true } })
 *   .body(CreateOrder)
 *   .handle((c) => orders.create(c.body));
 * ```
 */
export function IdempotencyPlugin(
  options: IdempotencyPluginOptions = {},
): ServerPlugin<{}, IdempotencyRouteConfigExtension> {
  const store = options.store ?? new InMemoryIdempotencyStore();
  const ttl = options.ttl ?? DEFAULT_TTL_MS;
  const lockTimeout = options.lockTimeout ?? DEFAULT_LOCK_TIMEOUT_MS;
  const userIdOf = options.userId ?? requireUserId;

  const answer = async (
    context: Context,
    settings: RouteIdempotencyConfig,
    next: () => Promise<Response>,
  ): Promise<Response> => {
    const key = context.req.header("idempotency-key");
    if (key === undefined) {
      return settings.required
        ? createApiJsonErrorResponse(400, {
            code: "IDEMPOTENCY_KEY_REQUIRED",
            message: "This route requires an Idempotency-Key header.",
          })
        : next();
    }
    if (!VALID_KEY.test(key)) {
      return createApiJsonErrorResponse(400, {
        code: "IDEMPOTENCY_KEY_INVALID",
        message:
          "The Idempotency-Key must be 1 to 255 visible ASCII characters.",
      });
    }

    const storeKey = storeKeyOf(await userIdOf(context), key);
    const claim: IdempotencyRecord = {
      fingerprint: await fingerprintOf(context),
      attempt: randomUUID(),
    };
    const existing = await store.claim(storeKey, claim, lockTimeout);
    if (existing) {
      return answerRepeat(existing, claim.fingerprint);
    }

    // The request has run by the time these are called, so a store that fails
    // here is logged and doesn't replace the answer.
    const settle = async (write: Promise<void>): Promise<void> => {
      try {
        await write;
      } catch (error) {
        console.error(
          `[IdempotencyStoreError] ${context.req.method} ${context.req.path}${requestIdLogSuffix(context)}`,
          error,
        );
      }
    };

    let stored: IdempotencyStoredResponse;
    try {
      const response = await next();
      if (response.status >= 400 || isEventStream(response)) {
        await settle(store.release(storeKey, claim.attempt));
        return response;
      }
      stored = await toStoredResponse(response);
    } catch (error) {
      await settle(store.release(storeKey, claim.attempt));
      throw error;
    }
    await settle(store.complete(storeKey, { ...claim, response: stored }, ttl));
    return toResponse(stored);
  };

  return {
    id: "pumice.js/idempotency",
    unique: true,
    apply({ server }) {
      const routes = (server as { routes: unknown }).routes as {
        addFromCurrentFile: (
          definition: RouteDefinition<object, undefined, object, object>,
        ) => string;
      };
      const originalAddFromCurrentFile = routes.addFromCurrentFile.bind(routes);

      routes.addFromCurrentFile = (definition) => {
        const { stream } = (definition.schema ?? {}) as RouteSchema;
        const settings = resolveSettings(
          definition.config as IdempotencyRouteConfigExtension | undefined,
        );
        // A key has no effect on reads, and a route's config covers all its methods.
        const takesWrites =
          definition.method === "any" ||
          WRITE_METHODS.has(definition.method.toUpperCase());
        if (stream && settings && takesWrites) {
          throw new Error(
            "A route with .stream() can't have `idempotency`: a stream isn't stored, so a repeat would run it again.",
          );
        }
        return originalAddFromCurrentFile({
          ...definition,
          aroundHooks: [
            ...(definition.aroundHooks ?? []),
            {
              run: async (context, routeConfig, next) => {
                const settings = resolveSettings(
                  routeConfig as IdempotencyRouteConfigExtension | undefined,
                );
                return settings && WRITE_METHODS.has(context.req.method)
                  ? answer(context, settings, next)
                  : next();
              },
            },
          ],
        });
      };
    },
  };
}

export { InMemoryIdempotencyStore } from "./store.js";
