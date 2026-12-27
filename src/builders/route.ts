/**
 * The route builder behind `server.route()`.
 *
 * Its typed surface is the two stage interfaces: the selection stage (route
 * params, config and procedures, then a method) and the method stage (the
 * method's schema, config and description, then `.handle()`). Each call
 * returns the next stage's type, so a chain only offers the calls that can
 * work there, and one that can't (a body on a GET, `.file()` with `.files()`)
 * is a compile error that says why.
 *
 * At runtime one `RouteChain` object plays every stage: it collects what the
 * chain declares and hands each method to the registration callback at
 * `.handle()`.
 */
import type { z } from "zod";
import { mergeRouteConfig } from "../config/routes.js";
import type { RouteConfig, WriteOnlyRouteConfigKeys } from "../types/config.js";
import type { FileConfig, FilesConfig } from "../types/file.js";
import type {
  ContextRefinementRule,
  ServerContextFields,
} from "../types/plugin.js";
import type {
  AnyAppliedRouteProcedure,
  AnyRouteProcedureDefinition,
  AppliedRouteProcedure,
  InferAppliedProcedureContributions,
  InferMergedParamsValue,
  RouteProcedureApplyOptions,
} from "../types/procedure.js";
import type {
  RouteDefinition,
  RouteHandler,
  RouteMethod,
  RouteRegistration,
} from "../types/route.js";
import type {
  HeadersAreAnObject,
  ObjectInputSchema,
  ParamsAreAnObject,
  QueryIsAnObject,
  RouteParamsSchema,
  RouteResponseSchema,
  RouteResponseSchemaInput,
  RouteSchema,
  RouteStreamSchema,
  RouteThrowsSchemaInput,
  RouteThrowsSchemaMap,
} from "../types/schema.js";
import type { DeepMergeObjects, Simplify } from "../utils/types.js";

/** What the compiler says about a body on a GET route. */
type GetHasNoBody =
  "A GET route has no body: read its input with .query(...), or use another method";
/** What the compiler says about an upload on a GET route. */
type GetTakesNoUploads =
  "A GET route takes no uploads: use .post(), .put() or .patch()";
/** What the compiler says about `.file()` and `.files()` on one route. */
type FileOrFiles =
  "A route takes one upload contract: keep .file(...) or .files(...)";
/** What the compiler says about `.stream()` and `.response()` on one route. */
type StreamOrResponse =
  "A route streams events or sends one response: keep .stream(...) or .response(...)";
/** What the compiler says about `.stream({})`. */
type StreamHasNoEvents =
  "A stream declares at least one event: name each one with the schema of its data";

/** {@link StreamHasNoEvents} when `TEvents` names no event, else `never`. */
type NoEventsIn<TEvents> = [keyof TEvents] extends [never]
  ? StreamHasNoEvents
  : never;

/**
 * The type of a builder method's argument: `TValue` when `TReason` is
 * `never`, else the reason itself, so the call is an error at its argument
 * that says why: "Argument of type 'ZodObject<…>' is not assignable to
 * parameter of type '"A GET route has no body: …"'".
 */
type Unless<TReason extends string, TValue> = [TReason] extends [never]
  ? TValue
  : TReason;

/**
 * The type of `this` on a builder method whose argument is optional, so it
 * can't carry the refusal: `unknown` (anything may call it) when `TReason` is
 * `never`, else the reason, which the compiler prints when the call is made:
 * "…is not assignable to method's 'this' of type '"A GET route takes no
 * uploads: …"'".
 */
type Refused<TReason extends string> = [TReason] extends [never]
  ? unknown
  : TReason;

/** `[TMethod] extends ["get"]`, without distributing over a union of methods. */
type IsGet<TMethod extends RouteMethod> = [TMethod] extends ["get"]
  ? true
  : false;

/**
 * The argument type of a method's own `.config(config)`: the config, with each
 * {@link WriteOnlyRouteConfigKeys} key it turns on (`true` or settings) on a
 * GET or OPTIONS method replaced by the key's reason. `false`, and a `boolean`
 * the compiler can't see the value of, pass.
 */
type CheckedMethodConfig<TConfig, TMethod extends RouteMethod> = [
  TMethod,
] extends ["get" | "options"]
  ? {
      [TKey in keyof TConfig]: TKey extends keyof WriteOnlyRouteConfigKeys
        ? TConfig[TKey] extends true | object
          ? WriteOnlyRouteConfigKeys[TKey]
          : TConfig[TKey]
        : TConfig[TKey];
    }
  : TConfig;

/**
 * `TCurrentSchema` with the keys of `TSchemaPatch` replaced by the patch's.
 * `Extract` is the identity on every real schema; it tells the compiler the
 * result is a `RouteSchema`, which it can't prove for a generic `Omit`
 * under `exactOptionalPropertyTypes`.
 */
type MergeRouteSchemaPatch<
  TCurrentSchema extends RouteSchema,
  TSchemaPatch extends Partial<RouteSchema>,
> = Extract<
  Simplify<Omit<TCurrentSchema, keyof TSchemaPatch> & TSchemaPatch>,
  RouteSchema
>;

/**
 * The argument type of `.schema(patch)`: the patch, with each key that can't
 * work turned into the reason. The same rules as the single-key methods, for
 * the schema the patch merges into; a key set to `undefined` declares nothing,
 * as at runtime.
 */
type CheckedSchemaPatch<
  TCurrentSchema extends RouteSchema,
  TSchemaPatch,
  TMethod extends RouteMethod,
> = {
  [TKey in keyof TSchemaPatch]: TSchemaPatch[TKey] extends undefined
    ? TSchemaPatch[TKey]
    : TKey extends "body"
      ? IsGet<TMethod> extends true
        ? GetHasNoBody
        : TSchemaPatch[TKey]
      : TKey extends "file" | "files"
        ? IsGet<TMethod> extends true
          ? GetTakesNoUploads
          : TKey extends "file"
            ? "files" extends keyof TSchemaPatch
              ? FileOrFiles
              : TCurrentSchema extends { files: FilesConfig }
                ? FileOrFiles
                : TSchemaPatch[TKey]
            : TCurrentSchema extends { file: FileConfig }
              ? FileOrFiles
              : TSchemaPatch[TKey]
        : TKey extends "response"
          ? "stream" extends keyof TSchemaPatch
            ? StreamOrResponse
            : TCurrentSchema extends { stream: RouteStreamSchema }
              ? StreamOrResponse
              : RouteResponseSchemaInput<TSchemaPatch[TKey]>
          : TKey extends "stream"
            ? TCurrentSchema extends { response: RouteResponseSchema }
              ? StreamOrResponse
              : [NoEventsIn<TSchemaPatch[TKey]>] extends [never]
                ? TSchemaPatch[TKey]
                : StreamHasNoEvents
            : TKey extends "throws"
              ? RouteThrowsSchemaInput<TSchemaPatch[TKey]>
              : TKey extends "query" | "headers"
                ? TSchemaPatch[TKey] extends z.ZodTypeAny
                  ? ObjectInputSchema<
                      TSchemaPatch[TKey],
                      TKey extends "query"
                        ? QueryIsAnObject
                        : HeadersAreAnObject
                    >
                  : TSchemaPatch[TKey]
                : TSchemaPatch[TKey];
};

/**
 * Stage of the route builder after an HTTP method has been selected
 * (e.g. after `.get()`, `.post()`).
 *
 * From here, callers attach schemas (body / query / headers / response /
 * throws / stream / file / files), per-method config, an optional
 * human-readable description, and finally call `.handle(handler)` to register
 * the method.
 *
 * `.handle()` returns the selection stage again, so a single chain can declare
 * multiple methods on the same path.
 *
 * A call that can't work is a compile error that names the reason:
 * - GET routes declare no `body`, `file` or `files`;
 * - a route has `.file()` or `.files()`, and `.stream()` or `.response()`;
 * - `.response()` takes 2xx statuses, `.throws()` 4xx;
 * - `.query()` and `.headers()` take a schema an object can pass;
 * - `.stream()` declares at least one event;
 * - a GET or OPTIONS method's `.config()` turns on no key that only acts on
 *   writes (`idempotency`).
 *
 * @typeParam TSchema Accumulated schema declared so far on this method.
 * @typeParam TMethod Selected HTTP method (`"get" | "post" | "put" | ...`).
 * @typeParam TParamsSchema Path-params schema declared at the route level via `.params(...)`.
 * @typeParam TContextExtensions Plugin-contributed context fields.
 * @typeParam TRouteConfigExtensions Plugin-contributed route-config keys.
 * @typeParam TContextRefinementRules Conditional context refinements based on effective config.
 * @typeParam TRouteConfig The server's default route config, deep-merged with the route-level `.route().config(...)` calls.
 * @typeParam TEffectiveConfig Method-level effective config after merging route defaults with `.config(...)` calls in this stage.
 * @typeParam TProcedures Tuple of procedures attached via `.procedure(...)` in the parent stage.
 */
export interface RouteBuilderMethodStage<
  TSchema extends RouteSchema = {},
  TMethod extends RouteMethod = RouteMethod,
  TParamsSchema extends RouteParamsSchema | undefined = undefined,
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TRouteConfig extends object = {},
  TEffectiveConfig extends object = TRouteConfig,
  TProcedures extends readonly AnyAppliedRouteProcedure[] = [],
> {
  /**
   * Declares the request body schema.
   *
   * The request body is parsed as JSON (or `multipart/form-data` if `.file()` /
   * `.files()` is also declared) and validated against `schema`. The validated
   * value is surfaced on `c.body` with full type inference.
   *
   * Equivalent to passing `body` to `.schema({ body: ... })`. Not on a GET
   * route.
   *
   * @example `.body(z.object({ name: z.string(), email: z.email() }))`
   */
  body<TBodySchema extends z.ZodTypeAny>(
    schema: Unless<
      IsGet<TMethod> extends true ? GetHasNoBody : never,
      TBodySchema
    >,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { body: TBodySchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Applies per-method runtime config.
   *
   * Deep-merged in precedence order: server defaults < route-level
   * `.route().config(...)` < this method-level call. Subsequent calls on the
   * same method are also deep-merged. The merged result drives plugin
   * behavior at request time (auth requirements, ratelimits, client-exposure
   * flags, etc.).
   *
   * Type-level: tightens `TEffectiveConfig` so plugin context refinements
   * (e.g. `c.auth.data` becoming non-optional) apply to this method's handler.
   * On a GET or OPTIONS method, a key that only acts on writes
   * (`idempotency: true`) is an error that says so.
   *
   * @example `.config({ authentication: { required: true }, ratelimit: { limit: 10, timeframe: 60_000 } })`
   */
  config<TNextConfig extends RouteConfig<TRouteConfigExtensions>>(
    config: CheckedMethodConfig<TNextConfig, TMethod>,
  ): RouteBuilderMethodStage<
    TSchema,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    DeepMergeObjects<TEffectiveConfig, TNextConfig>,
    TProcedures
  >;
  /**
   * Attaches a human-readable description to the method.
   *
   * Surfaced in registration logs and in the generated client manifest as
   * `methods[method].descriptor`. Has no runtime effect on routing.
   *
   * @example `.describe("Get a user by id")`
   */
  describe(
    description: string,
  ): RouteBuilderMethodStage<
    TSchema,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares several parts of the schema in one call. The keys it names
   * replace the ones declared before; the others are kept, so `.file()`
   * followed by `.schema({ response })` still has `c.file`.
   *
   * Available keys:
   * - `body`, `query`, `headers` — request validation; values surface on `c.body` / `c.query` / `c.headers`
   * - `file`, `files` — multipart upload contracts; values surface on `c.file` / `c.files` (non-GET only)
   * - `response` — success response schema (single Zod schema or `{ 2xx: schema }` map; constrains `c.json`, `c.response`, and the implicit handler return value)
   * - `throws` — typed error contracts per 4xx status; constrains `c.error` and validates thrown `ApiError`s
   * - `stream` — the events a streaming route sends, in place of `response`
   *
   * The keys follow the rules of their single methods: no `body`, `file` or
   * `files` on a GET, 2xx statuses in `response` and 4xx in `throws`, one of
   * `file` / `files` and of `stream` / `response`.
   *
   * @example
   * ```ts
   * .schema({
   *   query: z.object({ page: z.coerce.number().default(1) }),
   *   response: { 200: UserListSchema },
   *   throws: {
   *     404: { data: NotFoundDataSchema, message: "User not found" },
   *     422: { INVALID_INPUT: { data: ValidationDataSchema, issues: z.array(IssueSchema) } },
   *   },
   * })
   * ```
   */
  schema<TSchemaPatch extends RouteSchema>(
    schema: TSchemaPatch & CheckedSchemaPatch<TSchema, TSchemaPatch, TMethod>,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, TSchemaPatch>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares the query-string validation schema.
   *
   * Validated values are surfaced on `c.query`. Use `z.coerce.*` (or the
   * framework's auto-coercion of query strings) to convert raw strings into
   * numbers / booleans.
   *
   * @example `.query(z.object({ page: z.coerce.number().default(1), search: z.string().optional() }))`
   */
  query<TQuerySchema extends z.ZodTypeAny>(
    schema: ObjectInputSchema<TQuerySchema, QueryIsAnObject>,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { query: TQuerySchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares the request-headers validation schema.
   *
   * Validated values are surfaced on `c.headers`. Header names are matched
   * case-insensitively per HTTP semantics; declare them lowercase in the
   * schema.
   *
   * @example `.headers(z.object({ "x-api-key": z.string() }))`
   */
  headers<THeadersSchema extends z.ZodTypeAny>(
    schema: ObjectInputSchema<THeadersSchema, HeadersAreAnObject>,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { headers: THeadersSchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares the success-response schema.
   *
   * Two shapes are accepted:
   * - A single Zod schema applied to every 2xx response.
   * - A `{ status: schema }` map keyed by explicit 2xx codes.
   *
   * Constrains the type of `c.json(...)`, the explicit `c.response({ status, data })`
   * factory, and the implicit handler return value, which is sent as a 200:
   * with a map, a handler returns the 200's payload as is and sends any other
   * status with `c.response(...)`. Responses aren't validated at runtime: the
   * schema types the handler and describes the route in the manifests.
   *
   * Not with `.stream(...)`: a route sends events or one response.
   *
   * @example
   * ```ts
   * .response(UserSchema) // every 2xx returns User
   * .response({ 200: UserSchema, 201: CreatedUserSchema })
   * ```
   */
  response<TResponseSchema extends RouteResponseSchema>(
    schema: Unless<
      TSchema extends { stream: RouteStreamSchema } ? StreamOrResponse : never,
      TResponseSchema & RouteResponseSchemaInput<TResponseSchema>
    >,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { response: TResponseSchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares typed thrown-error contracts (4xx only).
   *
   * Three entry shapes per status:
   * - **Direct schema**: a Zod schema applied to `data`.
   *   `404: z.object({ id: z.string() })`
   * - **Descriptor**: `{ data?, issues?, message? }` for separately-typed
   *   payload + sub-error list + default message.
   *   `404: { data: NotFoundData, issues: z.array(IssueSchema), message: "User not found" }`
   * - **Code map**: `{ CODE: descriptor | schema }` when a single status
   *   represents multiple semantic codes.
   *   `400: { VALIDATION_FAILED: { data: ValidationData, issues: z.array(IssueSchema) } }`
   *
   * Constrains the union accepted by `c.error({ status, code?, data?, ... })`,
   * and validates errors thrown out of the handler against the matching entry.
   *
   * @example
   * ```ts
   * .throws({
   *   404: { data: NotFoundDataSchema, message: "Not found" },
   *   422: {
   *     INVALID_BODY: { data: BodyValidationSchema, issues: z.array(IssueSchema) },
   *     UNPROCESSABLE: { data: UnprocessableSchema },
   *   },
   * })
   * ```
   */
  throws<TThrowsSchema extends RouteThrowsSchemaMap>(
    schema: TThrowsSchema & RouteThrowsSchemaInput<TThrowsSchema>,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { throws: TThrowsSchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Makes the route a stream of server-sent events: event name -> schema of
   * its `data`. Takes the place of `.response(...)`.
   *
   * The handler is an async generator that yields `{ event, data }`, or
   * returns any other async iterable of them. An error thrown before the first
   * event is an ordinary error response; a later one ends the stream and
   * reaches the client as its last event. `c.signal` aborts when the client
   * leaves or the server closes.
   *
   * Like a response, the data is typed but not checked at runtime.
   *
   * @example
   * ```ts
   * .get()
   *   .stream({
   *     progress: z.object({ percent: z.number() }),
   *     done: z.object({ url: z.string() }),
   *   })
   *   .handle(async function* (c) {
   *     for await (const percent of runExport(c.params.id, c.signal)) {
   *       yield { event: "progress", data: { percent } };
   *     }
   *     yield { event: "done", data: { url: "/files/export.zip" } };
   *   });
   * ```
   */
  stream<TStreamSchema extends RouteStreamSchema>(
    events: Unless<
      | (TSchema extends { response: RouteResponseSchema }
          ? StreamOrResponse
          : never)
      | NoEventsIn<TStreamSchema>,
      TStreamSchema
    >,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { stream: TStreamSchema }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares a single-file upload contract.
   *
   * The request body is parsed as `multipart/form-data`. The file at
   * `config.fieldName` (default `"file"`) is surfaced on `c.file` (typed as
   * `UploadedFile` or `UploadedFile | undefined` depending on `required`).
   * Remaining non-file form fields are still validated against the declared
   * `body` schema, if any.
   *
   * Not on a GET route, and not with `.files(...)`.
   *
   * @example
   * ```ts
   * .post()
   *   .file({ fieldName: "avatar", maxSize: 5 * 1024 * 1024, allowedTypes: ["image/*"] })
   *   .body(z.object({ caption: z.string().optional() }))
   *   .handle(async (c) => { await uploads.save(c.file); return { ok: true }; });
   * ```
   */
  file<TFileConfig extends FileConfig = FileConfig>(
    this: Refused<
      IsGet<TMethod> extends true
        ? GetTakesNoUploads
        : TSchema extends { files: FilesConfig }
          ? FileOrFiles
          : never
    >,
    config?: TFileConfig,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { file: TFileConfig }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Declares a multi-file upload contract.
   *
   * The request body is parsed as `multipart/form-data`. Every file submitted
   * under `config.fieldName` (default `"files"`) is collected into `c.files`
   * (always an array). Remaining non-file form fields are still validated
   * against the declared `body` schema, if any.
   *
   * Not on a GET route, and not with `.file(...)`.
   *
   * @example
   * ```ts
   * .post()
   *   .files({ fieldName: "attachments", maxCount: 10, totalMaxSize: 50 * 1024 * 1024 })
   *   .handle(async (c) => { for (const f of c.files) await uploads.save(f); return { ok: true }; });
   * ```
   */
  files<TFilesConfig extends FilesConfig = FilesConfig>(
    this: Refused<
      IsGet<TMethod> extends true
        ? GetTakesNoUploads
        : TSchema extends { file: FileConfig }
          ? FileOrFiles
          : never
    >,
    config?: TFilesConfig,
  ): RouteBuilderMethodStage<
    MergeRouteSchemaPatch<TSchema, { files: TFilesConfig }>,
    TMethod,
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TEffectiveConfig,
    TProcedures
  >;
  /**
   * Finalizes route registration by attaching a request handler.
   *
   * Returns to the parent stage, so additional methods can be declared on the
   * same path (e.g. add a `.post()` after a `.get()` for the same file).
   *
   * Handler context (`c`):
   * - `c.body` / `c.query` / `c.headers` / `c.params` — validated request data,
   *   typed from the declared schemas. `c.params` is merged from the route
   *   plus every applied procedure (route wins on collision).
   * - `c.file` / `c.files` — populated only when `.file(...)` / `.files(...)` is declared.
   * - `c.procedures` — contributions from every procedure attached via
   *   `.procedure(...)` whose `applyOnMethods` includes this method.
   * - `c.json(payload, status?, headers?)` — JSON response (a 2xx is wrapped in the success envelope).
   * - `c.response({ status, data, code?, message?, issues? })` — explicit typed response.
   * - `c.error({ status, code?, data?, message?, issues? })` — typed `ApiError` factory; throw the result.
   * - `c.returns(payload)` — type-only assertion that the implicit return matches the declared schema.
   * - `c.signal` — only on a `.stream(...)` route; aborts when the stream is over.
   * - Plus any plugin-contributed fields (e.g. `c.auth`, `c.ratelimiting`).
   *
   * Handler return value:
   * - A value sent as a 200 in the success envelope: with `.response(...)`,
   *   its schema's payload, or the 200's when it's a map of statuses.
   * - The result of `c.response(...)` for an explicit status / metadata.
   * - A raw `Response` to bypass the framework envelope entirely.
   * - On a `.stream(...)` route, an async iterable of its events instead of these.
   *
   * @example
   * ```ts
   * .get()
   *   .schema({ response: { 200: UserSchema }, throws: { 404: { data: NotFoundData } } })
   *   .handle(async (c) => {
   *     const user = await users.find(c.params.id);
   *     if (!user) throw c.error({ status: 404, data: { id: c.params.id } });
   *     return user; // implicit 200 + envelope
   *   });
   * ```
   */
  handle(
    handler: RouteHandler<
      TSchema,
      TParamsSchema,
      Simplify<
        ServerContextFields<
          TContextExtensions,
          TContextRefinementRules,
          TEffectiveConfig
        >
      >,
      InferMergedParamsValue<TProcedures, TParamsSchema>,
      InferAppliedProcedureContributions<TProcedures, TMethod>
    >,
  ): RouteBuilderMethodSelectionStage<
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TProcedures
  >;
}

/**
 * Initial / re-entry stage of the route builder — the state returned by
 * `server.route()` and re-entered after each `.handle(...)` call.
 *
 * From here, callers configure values shared across every method declared on
 * the route (path params, route-level config, procedures), then pick an HTTP
 * method to enter the {@link RouteBuilderMethodStage}.
 *
 * Stage-level setup (must come BEFORE selecting an HTTP method):
 * - `.params(zodObject)` — path-params schema; merged with procedure params.
 * - `.config(partial)` — defaults for every method on this route.
 * - `.procedure(factory, options?)` — reusable per-request logic.
 *
 * Method selectors (each enters {@link RouteBuilderMethodStage}):
 * - `.get()`, `.post()`, `.put()`, `.patch()`, `.delete()`, `.options()`, `.any()`.
 *
 * After `.handle(...)` registers a method, the chain returns here and you can
 * declare another method on the same path.
 *
 * @typeParam TParamsSchema Path-params schema declared via `.params(...)`.
 * @typeParam TContextExtensions Plugin-contributed context fields.
 * @typeParam TRouteConfigExtensions Plugin-contributed route-config keys.
 * @typeParam TContextRefinementRules Conditional context refinements based on effective config.
 * @typeParam TRouteConfig The server's default route config, deep-merged with the route-level `.config(...)` calls.
 * @typeParam TProcedures Tuple of procedures attached via `.procedure(...)`, in order.
 */
export interface RouteBuilderMethodSelectionStage<
  TParamsSchema extends RouteParamsSchema | undefined = undefined,
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TRouteConfig extends object = {},
  TProcedures extends readonly AnyAppliedRouteProcedure[] = [],
> {
  /**
   * Declares the path-params schema shared by every method on this route.
   *
   * The schema is merged with each attached procedure's `params` schema
   * (procedure params first, route params last — so route keys win on
   * collision). Mixed sources must all be `z.object(...)` schemas.
   *
   * Validated values are surfaced on `c.params`.
   *
   * Must be called before selecting an HTTP method; calling it after `.get()`
   * (etc.) throws.
   *
   * @example
   * ```ts
   * // src/routes/users/[userId]/posts/[postId]/route.ts
   * server.route()
   *   .params(z.object({ userId: z.coerce.number(), postId: z.coerce.number() }))
   *   .get().handle((c) => ({ userId: c.params.userId, postId: c.params.postId }));
   * ```
   */
  params<TNextParamsSchema extends RouteParamsSchema>(
    schema: ObjectInputSchema<TNextParamsSchema, ParamsAreAnObject>,
  ): RouteBuilderMethodSelectionStage<
    TNextParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Sets route-level config defaults applied to every method declared on this
   * route (and deep-merged with method-level `.config(...)` calls).
   *
   * Precedence: server defaults < route-level (this) < method-level. Multiple
   * route-level calls deep-merge.
   *
   * After a method is selected, `.config(...)` is the method stage's: it
   * applies to that method only.
   *
   * @example `.config({ authentication: { required: true } })`
   */
  config<TNextConfig extends RouteConfig<TRouteConfigExtensions>>(
    config: TNextConfig,
  ): RouteBuilderMethodSelectionStage<
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    DeepMergeObjects<TRouteConfig, TNextConfig>,
    TProcedures
  >;
  /**
   * Attaches a procedure to every method declared from this builder.
   *
   * - Procedures run in the order attached, after request validation and
   *   before the route handler.
   * - `options.applyOnMethods` narrows which methods execute the procedure;
   *   `c.procedures` types automatically reflect that filter (procedures
   *   excluded for the current method are typed as absent).
   * - The procedure's `paramsSchema` is merged into the route's params schema
   *   regardless of `applyOnMethods` (path params are always present).
   * - Call the factory with use-site config: `userProcedure({ skipOwnershipCheck: true })`.
   *
   * Must be called before selecting an HTTP method.
   *
   * @example
   * ```ts
   * server.route()
   *   .procedure(userProcedure())
   *   .procedure(adminGuard(), { applyOnMethods: ["delete"] })
   *   .get().handle((c) => c.procedures.user)
   *   .delete().handle(async (c) => { await users.remove(c.procedures.user.id); });
   * ```
   */
  procedure<
    TProcedure extends AnyRouteProcedureDefinition,
    TMethods extends readonly RouteMethod[] | undefined = undefined,
  >(
    procedure: TProcedure,
    options?: RouteProcedureApplyOptions<TMethods>,
  ): RouteBuilderMethodSelectionStage<
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    readonly [...TProcedures, AppliedRouteProcedure<TProcedure, TMethods>]
  >;
  /**
   * Selects a wildcard route that matches every HTTP method on this path.
   *
   * Useful for catch-all proxies, OPTIONS handlers, or shared response
   * shapers. Equivalent to Hono's `app.all(...)`.
   *
   * @example `server.route().any().handle((c) => c.text("ok"));`
   */
  any(): RouteBuilderMethodStage<
    {},
    "any",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `GET` route.
   *
   * GET-specific constraints enforced at type level:
   * - No request body (`.body()` / `body` in `.schema()`).
   * - No file uploads (`.file()` / `.files()`).
   *
   * @example `server.route().get().schema({ response: UserSchema }).handle((c) => user);`
   */
  get(): RouteBuilderMethodStage<
    {},
    "get",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `POST` route.
   *
   * Typically used for resource creation. Supports body validation and file
   * uploads (single via `.file(...)` or multi via `.files(...)`).
   *
   * @example
   * ```ts
   * server.route()
   *   .post()
   *   .body(z.object({ name: z.string() }))
   *   .schema({ response: { 201: UserSchema } })
   *   .handle(async (c) => c.response({ status: 201, data: await users.create(c.body) }));
   * ```
   */
  post(): RouteBuilderMethodStage<
    {},
    "post",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `PUT` route.
   *
   * Typically used for full-resource replacement (idempotent). Supports body
   * validation and file uploads.
   *
   * @example
   * ```ts
   * server.route()
   *   .put()
   *   .body(UserSchema)
   *   .handle(async (c) => users.replace(c.params.id, c.body));
   * ```
   */
  put(): RouteBuilderMethodStage<
    {},
    "put",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `PATCH` route.
   *
   * Typically used for partial-resource update. Supports body validation and
   * file uploads.
   *
   * @example
   * ```ts
   * server.route()
   *   .patch()
   *   .body(z.object({ name: z.string().optional() }))
   *   .handle(async (c) => users.update(c.params.id, c.body));
   * ```
   */
  patch(): RouteBuilderMethodStage<
    {},
    "patch",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `DELETE` route.
   *
   * Typically used for resource deletion. Supports body validation when the
   * client needs to send confirmation payloads.
   *
   * @example
   * ```ts
   * server.route()
   *   .delete()
   *   .response({ 204: z.void() })
   *   .handle(async (c) => { await users.remove(c.params.id); return c.response({ status: 204, data: undefined }); });
   * ```
   */
  delete(): RouteBuilderMethodStage<
    {},
    "delete",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
  /**
   * Selects an HTTP `OPTIONS` route.
   *
   * Typically used for explicit CORS preflight responses or to advertise
   * allowed methods. Most apps rely on the {@link CorsPlugin} instead.
   *
   * @example
   * ```ts
   * server.route()
   *   .options()
   *   .handle((c) => new Response(null, { headers: { Allow: "GET, POST" } }));
   * ```
   */
  options(): RouteBuilderMethodStage<
    {},
    "options",
    TParamsSchema,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TRouteConfig,
    TRouteConfig,
    TProcedures
  >;
}

/** Any method's handler, as registered: its types live on the stages. */
type RegisteredRouteHandler<TContextExtensions extends object> = RouteHandler<
  RouteSchema,
  RouteParamsSchema | undefined,
  TContextExtensions
>;

/**
 * The route builder at runtime: one object for every stage of a chain.
 *
 * `method` is the method being declared: set by `.get()` and the other
 * selectors, cleared by `.handle()`, which registers it with the schema
 * `declared` for it. The checks here repeat what the stage types refuse, for
 * callers without them (plain JavaScript, casts).
 */
class RouteChain<
  TContextExtensions extends object,
  TRouteConfigExtensions extends object,
> {
  private method: RouteMethod | undefined;
  private description: string | undefined;
  private declared: RouteSchema = {};
  private methodConfig: RouteConfig<TRouteConfigExtensions> = {};
  private routeConfig: RouteConfig<TRouteConfigExtensions> = {};
  private routeParams: RouteParamsSchema | undefined;
  private readonly procedures: AnyAppliedRouteProcedure[] = [];

  public constructor(
    private readonly register: RouteRegistration<
      TContextExtensions,
      TRouteConfigExtensions
    >,
  ) {}

  public params(schema: RouteParamsSchema): this {
    this.assertNoMethod("params");
    this.routeParams = schema;
    return this;
  }

  public procedure(
    procedure: AnyRouteProcedureDefinition,
    options?: RouteProcedureApplyOptions<readonly RouteMethod[] | undefined>,
  ): this {
    this.assertNoMethod("procedure");
    this.procedures.push({
      procedure,
      applyOnMethods: options?.applyOnMethods,
    });
    return this;
  }

  /** Route-level before a method is selected, method-level after. */
  public config(config: RouteConfig<TRouteConfigExtensions>): this {
    if (this.method) {
      this.methodConfig = mergeRouteConfig(this.methodConfig, config);
    } else {
      this.routeConfig = mergeRouteConfig(this.routeConfig, config);
    }
    return this;
  }

  public any(): this {
    return this.selectMethod("any");
  }

  public get(): this {
    return this.selectMethod("get");
  }

  public post(): this {
    return this.selectMethod("post");
  }

  public put(): this {
    return this.selectMethod("put");
  }

  public patch(): this {
    return this.selectMethod("patch");
  }

  public delete(): this {
    return this.selectMethod("delete");
  }

  public options(): this {
    return this.selectMethod("options");
  }

  public describe(description: string): this {
    this.assertMethod("describe");
    this.description = description;
    return this;
  }

  public schema(schema: RouteSchema): this {
    this.assertMethod("schema");
    return this.addToSchema(schema);
  }

  public body(schema: z.ZodTypeAny): this {
    this.assertMethod("body");
    return this.addToSchema({ body: schema });
  }

  public query(schema: z.ZodTypeAny): this {
    this.assertMethod("query");
    return this.addToSchema({ query: schema });
  }

  public headers(schema: z.ZodTypeAny): this {
    this.assertMethod("headers");
    return this.addToSchema({ headers: schema });
  }

  public response(schema: RouteResponseSchema): this {
    this.assertMethod("response");
    return this.addToSchema({ response: schema });
  }

  public throws(schema: RouteThrowsSchemaMap): this {
    this.assertMethod("throws");
    return this.addToSchema({ throws: schema });
  }

  public stream(events: RouteStreamSchema): this {
    this.assertMethod("stream");
    return this.addToSchema({ stream: events });
  }

  public file(config: FileConfig = {}): this {
    this.assertMethod("file");
    return this.addToSchema({ file: config });
  }

  public files(config: FilesConfig = {}): this {
    this.assertMethod("files");
    return this.addToSchema({ files: config });
  }

  public handle(handler: RegisteredRouteHandler<TContextExtensions>): this {
    if (!this.method) {
      throw new Error(
        "Invalid route chain: call an HTTP method first. Example: server.route().get().handle((c) => c.text('ok')).",
      );
    }

    const definition: RouteDefinition<
      RouteSchema,
      RouteParamsSchema | undefined,
      TContextExtensions,
      TRouteConfigExtensions
    > = {
      method: this.method,
      handle: handler,
      params: this.routeParams,
      description: this.description,
      schema: Object.keys(this.declared).length > 0 ? this.declared : undefined,
      config: mergeRouteConfig(this.routeConfig, this.methodConfig),
      procedures: this.procedures.length > 0 ? [...this.procedures] : undefined,
    };
    this.register(definition);

    this.method = undefined;
    return this;
  }

  private selectMethod(method: RouteMethod): this {
    if (this.method) {
      throw new Error(
        `Invalid route chain: .${this.method}() must be followed by .handle(...) before selecting another method. Example: server.route().${this.method}().handle((c) => c.text('ok')).`,
      );
    }

    this.method = method;
    this.description = undefined;
    this.declared = {};
    this.methodConfig = {};
    return this;
  }

  private assertNoMethod(caller: "params" | "procedure"): void {
    if (this.method) {
      throw new Error(
        `Invalid route chain: call .${caller}(...) before selecting an HTTP method.`,
      );
    }
  }

  private assertMethod(caller: string): void {
    if (!this.method) {
      const example =
        caller === "describe"
          ? "describe('description')."
          : `${caller}(/* schema */).`;
      throw new Error(
        `Invalid route chain: call an HTTP method before .${caller}(...). Example: server.route().get().${example}handle((c) => c.text('ok')).`,
      );
    }
  }

  /** Merges `patch` into the method's schema, refusing what can't work. */
  private addToSchema(patch: RouteSchema): this {
    if (this.method === "get" && patch.body !== undefined) {
      throw new Error("GET routes cannot define a request body schema.");
    }
    if (
      this.method === "get" &&
      (patch.file !== undefined || patch.files !== undefined)
    ) {
      throw new Error("GET routes cannot accept file uploads.");
    }

    const merged: RouteSchema = { ...this.declared, ...patch };
    if (merged.file !== undefined && merged.files !== undefined) {
      throw new Error(
        "Cannot combine .file(...) and .files(...) on the same route — choose one.",
      );
    }
    this.declared = merged;
    return this;
  }
}

/**
 * Creates a fresh route builder whose `.handle()` passes each method's
 * definition to `register`. `server.route()` calls it with a callback that
 * registers the definition for the file being loaded.
 */
export function createRouteBuilder<
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
>(
  register: RouteRegistration<TContextExtensions, TRouteConfigExtensions>,
): RouteBuilderMethodSelectionStage<
  undefined,
  TContextExtensions,
  TRouteConfigExtensions,
  TContextRefinementRules,
  TDefaultRouteConfig
> {
  // The stage interfaces are the typed surface and `RouteChain` only stores
  // what the chain declared: each call returns the same object, typed as the
  // stage that follows. Their method signatures differ only in those types.
  return new RouteChain(
    register,
  ) as unknown as RouteBuilderMethodSelectionStage<
    undefined,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  >;
}
