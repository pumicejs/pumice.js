import type {
  AnyRouteProcedureDefinition,
  ProcedureParamsSchema,
  RouteProcedureFactory,
  RouteProcedureHandler,
} from "../types/procedure.js";
import type { ContextRefinementRule } from "../types/plugin.js";
import type {
  ObjectInputSchema,
  ParamsAreAnObject,
  RouteThrowsSchema,
  RouteThrowsSchemaInput,
  RouteThrowsSchemaMap,
} from "../types/schema.js";

/**
 * Fluent builder returned by `server.procedure()`.
 *
 * A procedure is a reusable per-request unit that:
 * - Optionally accepts use-site config (type-only).
 * - Optionally requires path params (merged with the route's own).
 * - Runs a handler after request validation and before the route handler.
 * - Contributes its return value to `c.procedures` for the route to consume.
 *
 * Chain order:
 *
 * ```text
 * server.procedure()
 *   ├── .config<TConfig>()        // type-only declaration of the config shape callers must pass
 *   ├── .params(zodObject)        // path-params schema merged with the route's params
 *   ├── .throws({...})            // 4xx errors the handler throws, added to every route it runs on
 *   └── .handle(async (c) => ...) // returns a factory; call it to get a definition for `route().procedure(...)`
 * ```
 *
 * The factory returned by `.handle(...)` is what callers attach to a route:
 * `route().procedure(myProcedure(useSiteConfig))`.
 *
 * @typeParam TConfig Use-site config shape declared via `.config<T>()` (defaults to `{}`).
 * @typeParam TParamsSchema Path-params schema declared via `.params(...)`.
 * @typeParam TContextExtensions Plugin-contributed context fields visible inside the handler.
 * @typeParam TContextRefinementRules Conditional context refinements applied based on default route config.
 * @typeParam TDefaultRouteConfig Server-wide default route config used to decide which refinements apply.
 * @typeParam TThrowsSchema Errors declared via `.throws(...)`; `undefined` means any 4xx.
 *
 * @example
 * ```ts
 * // src/procedures/user.ts
 * export const userProcedure = server.procedure()
 *   .config<{ skipOwnershipCheck?: boolean }>()
 *   .params(z.object({ userId: z.coerce.number() }))
 *   .throws({ 404: z.void(), 403: { NOT_OWNER: z.void() } })
 *   .handle(async (c) => {
 *     const user = await repos.users.find(c.params.userId);
 *     if (!user) throw c.error({ status: 404 });
 *     if (!c.config.skipOwnershipCheck && user.id !== c.auth.data.user.id) {
 *       throw c.error({ status: 403, code: "NOT_OWNER" });
 *     }
 *     return { user };
 *   });
 *
 * // src/routes/users/[userId]/route.ts
 * server.route()
 *   .procedure(userProcedure())
 *   .get().handle((c) => ({ user: c.procedures.user }));
 * ```
 */
export interface ProcedureBuilderStage<
  TConfig extends object = {},
  TParamsSchema extends ProcedureParamsSchema | undefined = undefined,
  TContextExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
  TThrowsSchema extends RouteThrowsSchema | undefined = undefined,
> {
  /**
   * Declares the config shape this procedure accepts at use-site.
   *
   * Type-only — there is no runtime validation. The factory returned by
   * `.handle(...)` becomes mandatory-arg if `TNextConfig` has any required
   * keys, and optional-arg otherwise.
   *
   * Inside the handler, the resolved config is available on `c.config`.
   *
   * @example
   * ```ts
   * server.procedure()
   *   .config<{ skipOwnershipCheck?: boolean; minRole?: "staff" | "admin" }>()
   *   .handle((c) => { c.config.minRole; });
   *
   * // use-site:
   * .procedure(myProcedure({ skipOwnershipCheck: true }))
   * ```
   */
  config<TNextConfig extends object>(): ProcedureBuilderStage<
    TNextConfig,
    TParamsSchema,
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;

  /**
   * Declares path params this procedure expects.
   *
   * The schema is merged with the route's own params at registration. Mixed
   * sources must all be `z.object(...)`. The route's own `.params(...)` wins
   * on colliding keys, and the procedure then receives the value the route's
   * schema produced.
   *
   * Inside the handler, the validated params are available on `c.params`.
   *
   * @example
   * ```ts
   * server.procedure()
   *   .params(z.object({ userId: z.coerce.number() }))
   *   .handle((c) => repos.users.find(c.params.userId));
   * ```
   */
  params<TNextParamsSchema extends ProcedureParamsSchema>(
    schema: ObjectInputSchema<TNextParamsSchema, ParamsAreAnObject>,
  ): ProcedureBuilderStage<
    TConfig,
    TNextParamsSchema,
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;

  /**
   * Declares the 4xx errors this procedure throws, in the same form as a
   * route's `.throws(...)`: a schema, a `{ data?, issues?, message? }`
   * descriptor, or a map of codes per status.
   *
   * Every route the procedure runs on gets them: they are checked, and listed
   * in the manifests, together with the route's own. Codes of the same status
   * add up; a status or code declared twice with different data or issues stops
   * the server from loading.
   *
   * Constrains `c.error({ status, code?, data?, ... })` inside the handler.
   *
   * @example
   * ```ts
   * server.procedure()
   *   .params(z.object({ postId: z.string() }))
   *   .throws({
   *     404: z.void(),
   *     403: { NOT_OWNER: { message: "This isn't your post." } },
   *   })
   *   .handle(async (c) => {
   *     const post = await repos.posts.find(c.params.postId);
   *     if (!post) throw c.error({ status: 404 });
   *     return { post };
   *   });
   * ```
   */
  throws<TNextThrowsSchema extends RouteThrowsSchemaMap>(
    schema: TNextThrowsSchema & RouteThrowsSchemaInput<TNextThrowsSchema>,
  ): ProcedureBuilderStage<
    TConfig,
    TParamsSchema,
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TNextThrowsSchema
  >;

  /**
   * Finalizes the procedure with a request-time handler and returns a factory.
   *
   * Handler context (`c`):
   * - `c.params` — validated procedure params.
   * - `c.config` — use-site config supplied to the factory.
   * - Plugin-contributed fields (e.g. `c.auth`) and any default-config
   *   refinements (e.g. `c.auth.data` non-optional when `authentication.required`
   *   is the default).
   * - `c.error({...})` — typed `ApiError` factory; throw to surface 4xx errors.
   *   Takes what `.throws(...)` declares, or any 4xx when nothing is declared.
   * - The rest of Hono's `Context`, so `c` can be passed to Hono helpers.
   *
   * Handler return value:
   * - Returning a non-empty object **contributes those keys** to `c.procedures`
   *   on every route that attaches this procedure (typed precisely from the
   *   inferred return type): `return { user }` gives `c.procedures.user`.
   * - Returning `void` / `undefined` contributes nothing.
   *
   * The returned factory is callable as `myProcedure(config)` (or just
   * `myProcedure()` if `TConfig` has no required keys) and yields the value
   * passed to `route().procedure(...)`. The definition it returns keeps the
   * params and throws declared before `.handle()`.
   *
   * @example
   * ```ts
   * const userProcedure = server.procedure()
   *   .config<{ skipOwnershipCheck?: boolean }>()
   *   .params(z.object({ userId: z.coerce.number() }))
   *   .handle(async (c) => {
   *     const user = await repos.users.find(c.params.userId);
   *     if (!user) throw c.error({ status: 404 });
   *     return { user }; // c.procedures.user typed as User
   *   });
   *
   * // attach to a route:
   * server.route()
   *   .procedure(userProcedure({ skipOwnershipCheck: true }))
   *   .get().handle((c) => c.procedures.user);
   * ```
   */
  handle<TContributions extends object | void | undefined>(
    handler: RouteProcedureHandler<
      TConfig,
      TParamsSchema,
      TContributions,
      TContextExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig,
      TThrowsSchema
    >,
  ): RouteProcedureFactory<
    TConfig,
    TParamsSchema,
    Awaited<TContributions> extends object ? Awaited<TContributions> : {},
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig,
    TThrowsSchema
  >;
}

/** The procedure builder at runtime; its types live on {@link ProcedureBuilderStage}. */
type ProcedureChain = {
  config(): ProcedureChain;
  params(schema: ProcedureParamsSchema): ProcedureChain;
  throws(schema: RouteThrowsSchema): ProcedureChain;
  handle(
    handler: AnyRouteProcedureDefinition["handler"],
  ): (config?: object) => AnyRouteProcedureDefinition;
};

/**
 * Creates a fresh procedure builder. `server.procedure()` calls it with the
 * server's context extensions, refinement rules and default route config, so
 * the handler's context matches the server's.
 */
export function createProcedureBuilder<
  TContextExtensions extends object,
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
>(): ProcedureBuilderStage<
  {},
  undefined,
  TContextExtensions,
  TContextRefinementRules,
  TDefaultRouteConfig
> {
  let paramsSchema: ProcedureParamsSchema | undefined;
  let throws: RouteThrowsSchema | undefined;

  const builder: ProcedureChain = {
    config: () => builder,
    params(schema) {
      paramsSchema = schema;
      return builder;
    },
    throws(schema) {
      throws = schema;
      return builder;
    },
    handle(handler) {
      // What was declared up to now: a later `.params()` on the same builder
      // doesn't change procedures it already made.
      const declared = { paramsSchema, throws };
      return (config = {}) => ({ config, ...declared, handler });
    },
  };

  // `ProcedureBuilderStage` is the typed surface and `ProcedureChain` only
  // stores what the chain declared: each call returns the same object, typed
  // as the stage that follows.
  return builder as unknown as ProcedureBuilderStage<
    {},
    undefined,
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  >;
}
