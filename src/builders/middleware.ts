import type {
  MiddlewareHandler,
  MiddlewareRegistration,
} from "../types/middleware.js";
import type { ContextRefinementRule } from "../types/plugin.js";
import type {
  RouteThrowsSchema,
  RouteThrowsSchemaInput,
  RouteThrowsSchemaMap,
} from "../types/schema.js";

/**
 * Fluent builder returned by `server.middleware()`.
 *
 * A middleware is scoped to the directory of the file that calls
 * `server.middleware()` (a `middleware.ts` or `*.mw.ts` during route
 * discovery) and runs for every route registered in that directory or any
 * nested directory. Routing groups like `(auth-stuff)` count as directories
 * for scoping even though they are stripped from the URL path.
 *
 * Chain order:
 *
 * ```text
 * server.middleware()
 *   ├── .describe(string)         // optional human-readable description (logs)
 *   ├── .throws({...})            // 4xx errors the handler throws, added to every route it runs for
 *   └── .handle((c, next) => ...) // finalizes — registers the middleware
 * ```
 *
 * Execution order: outermost (root) → innermost (deepest directory). Within
 * a single directory, middlewares run in registration order.
 *
 * Hono-style flow:
 * - Call `next()` to continue down the chain into the route pipeline; the
 *   resolved value is the final `Response`.
 * - Throw `c.error({...})` to stop with an error the route's contract knows.
 * - Return (or resolve to) a `Response` to short-circuit the route entirely.
 *   It's sent as it is, unchecked.
 * - `(c, next) => next()` is a no-op passthrough.
 *
 * @example
 * ```ts
 * // src/routes/(staff)/middleware.ts — applies to every route under (staff)
 * server.middleware()
 *   .describe("Staff-only guard")
 *   .throws({ 403: { STAFF_ONLY: { message: "Staff only." } } })
 *   .handle(async (c, next) => {
 *     if (!c.auth.data?.user.isStaff) {
 *       throw c.error({ status: 403, code: "STAFF_ONLY" });
 *     }
 *     return next();
 *   });
 * ```
 */
export interface MiddlewareBuilderStage<
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> {
  /**
   * Attaches a human-readable description to the middleware.
   *
   * Surfaced in registration logs and in the route manager — useful for
   * tooling that introspects the running app. Has no runtime effect on the
   * pipeline.
   *
   * @example `.describe("Enforces staff-only access")`
   */
  describe(
    description: string,
  ): MiddlewareBuilderStage<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;

  /**
   * Declares the 4xx errors this middleware throws, in the same form as a
   * route's `.throws(...)`: a schema, a `{ data?, issues?, message? }`
   * descriptor, or a map of codes per status.
   *
   * Every route in the middleware's directory and below gets them, for every
   * method: they are checked, and listed in the manifests, together with those
   * of its procedures and its own. Codes of the same status add up; a status or
   * code declared twice with different data or issues stops the server from
   * loading.
   *
   * Constrains `c.error({ status, code?, data?, ... })` inside the handler.
   *
   * @example
   * ```ts
   * server.middleware()
   *   .throws({ 403: { STAFF_ONLY: { message: "Staff only." } } })
   *   .handle((c, next) => {
   *     if (!c.auth.data?.user.isStaff) {
   *       throw c.error({ status: 403, code: "STAFF_ONLY" });
   *     }
   *     return next();
   *   });
   * ```
   */
  throws<TNextThrowsSchema extends RouteThrowsSchemaMap>(
    schema: TNextThrowsSchema & RouteThrowsSchemaInput<TNextThrowsSchema>,
  ): MiddlewareBuilderStage<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TNextThrowsSchema
  >;

  /**
   * Finalizes the middleware with its request-time handler.
   *
   * The handler receives `(c, next)`:
   * - `c` is Hono's context with plugin-contributed extensions (e.g.
   *   `c.auth`) and any default-config refinements applied; it can be passed
   *   to Hono helpers such as `getCookie(c)`.
   * - `c.error({...})` is the typed `ApiError` factory; throw what it returns.
   *   Takes what `.throws(...)` declares, or any 4xx when nothing is declared.
   * - `next()` returns a `Promise<Response>` — `await`-ing it runs the rest
   *   of the chain plus the route pipeline (validation → procedures → handler).
   * - Returning (or resolving to) a `Response` short-circuits the chain.
   * - Returning `void` without calling `next()` is treated as a passthrough
   *   (the chain continues), but this is a defensive recovery — call
   *   `next()` explicitly when you mean to continue.
   *
   * @example
   * ```ts
   * .handle(async (c, next) => {
   *   const start = Date.now();
   *   const response = await next();
   *   console.log(`${c.req.method} ${c.req.path} -> ${response.status} (${Date.now() - start}ms)`);
   *   return response;
   * });
   * ```
   */
  handle(
    handler: MiddlewareHandler<
      TContextExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig,
      TThrowsSchema
    >,
  ): void;
}

/**
 * Creates a fresh middleware builder whose `.handle()` passes the definition
 * to `register`. `server.middleware()` calls it with a callback that scopes
 * the middleware to the directory of the file being loaded.
 */
export function createMiddlewareBuilder<
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
>(
  register: MiddlewareRegistration,
): MiddlewareBuilderStage<
  TContextExtensions,
  TContextRefinementRules,
  TDefaultRouteConfig
> {
  let description: string | undefined;
  let throws: RouteThrowsSchema | undefined;

  const builder: MiddlewareBuilderStage<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  > = {
    describe(nextDescription) {
      description = nextDescription;
      return builder;
    },
    throws<TNextThrowsSchema extends RouteThrowsSchemaMap>(
      schema: TNextThrowsSchema & RouteThrowsSchemaInput<TNextThrowsSchema>,
    ) {
      throws = schema;
      // The same object: only the type of `c.error` in `.handle()` changes.
      return builder as unknown as MiddlewareBuilderStage<
        TContextExtensions,
        TContextRefinementRules,
        TDefaultRouteConfig,
        TNextThrowsSchema
      >;
    },
    handle(handler) {
      register({
        handle: handler,
        description,
        throws,
      });
    },
  };

  return builder;
}
