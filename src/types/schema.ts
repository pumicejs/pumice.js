/**
 * A route's schema contract (`RouteSchema`) and the types inferred from it:
 * what a handler's `c.body` / `c.query` / ... hold, what `c.error`,
 * `c.response` and `c.json` take, and what the handler may return.
 */
import type { Context } from "hono";
import type { z } from "zod";
import type { ApiError, ApiErrorIssue } from "../errors/api.js";
import type { FileConfig, FilesConfig, UploadedFile } from "./file.js";
import type { Simplify } from "../utils/types.js";

/** Any zod schema accepted for a route's or a procedure's path params. */
export type RouteParamsSchema = z.ZodTypeAny;

/** What the compiler says about a params schema that can't take an object. */
export type ParamsAreAnObject =
  "Path params arrive as an object: declare them with z.object(...)";
/** What the compiler says about a query schema that can't take an object. */
export type QueryIsAnObject =
  "A query string arrives as an object: declare it with z.object(...)";
/** What the compiler says about a headers schema that can't take an object. */
export type HeadersAreAnObject =
  "Headers arrive as an object: declare them with z.object(...)";

/**
 * `TSchema` when it can accept an object, which path params, a query string
 * and headers always arrive as; else `TReason`, so a `z.string()` there is an
 * error that says why instead of a 400 on every request.
 *
 * Judged by the schema's input: an object type (not an array) anywhere in it,
 * or `unknown` / `any`, which `z.unknown()`, `z.any()` and the `z.coerce.*`
 * schemas take.
 */
export type ObjectInputSchema<
  TSchema extends z.ZodTypeAny,
  TReason extends string,
> =
  unknown extends z.input<TSchema>
    ? TSchema
    : [Exclude<Extract<z.input<TSchema>, object>, readonly unknown[]>] extends [
          never,
        ]
      ? TReason
      : TSchema;

/**
 * The output type of a zod schema, or `TFallback` when no schema was
 * declared (`undefined`).
 */
export type InferSchemaOr<TSchema, TFallback> = TSchema extends z.ZodTypeAny
  ? z.infer<TSchema>
  : TFallback;

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
type NumberFromString<TValue extends string> =
  TValue extends `${infer TValueAsNumber extends number}`
    ? TValueAsNumber
    : never;

/** Every status from 200 to 299: what `.response()` may declare. */
export type SuccessStatusCode = NumberFromString<`2${Digit}${Digit}`>;
/** Every status from 400 to 499: what `.throws()` may declare and `c.error` take. */
export type ErrorStatusCode = NumberFromString<`4${Digit}${Digit}`>;

/**
 * Map of success status code -> response payload schema.
 *
 * Example:
 * `{ 200: UserSchema, 201: CreatedUserSchema }`
 */
export type RouteResponseSchemaMap = Record<number, z.ZodTypeAny>;
/**
 * Allowed response declaration shapes:
 * - a single schema used for all 2xx responses
 * - a map of explicit 2xx statuses to schemas
 */
export type RouteResponseSchema = z.ZodTypeAny | RouteResponseSchemaMap;
/**
 * Fine-grained thrown error schema declaration for one status/code.
 *
 * - `data`: structured error payload
 * - `issues`: list (or object) of sub-errors/validation issues
 */
export type RouteThrowDescriptor = {
  /**
   * Error payload schema for this throw entry.
   *
   * Example:
   * `data: z.object({ name: z.string() })`
   */
  data?: z.ZodTypeAny;
  /**
   * Optional schema for issue/sub-error structures attached via `error.issues`.
   *
   * When omitted, issues default to `ApiErrorIssue[]`.
   */
  issues?: z.ZodTypeAny;
  /**
   * Optional default error message for this throw entry.
   *
   * Used only when `context.error(...)` does not provide an explicit message.
   */
  message?: string;
};
/**
 * A thrown error entry can be a single payload schema or a descriptor with
 * separate `data` and `issues` schemas.
 */
export type RouteThrowSchema = z.ZodTypeAny | RouteThrowDescriptor;
/**
 * Optional second-level throws map keyed by semantic error code.
 *
 * Example:
 * `{ INVALID_EMAIL: { data: ValidationData, issues: z.array(IssueSchema) } }`
 */
export type RouteThrowsCodeSchemaMap = Record<string, RouteThrowSchema>;
/**
 * Main throws map keyed by 4xx HTTP status.
 *
 * Example:
 * `{
 *   404: { data: NotFoundData, issues: z.array(IssueSchema) },
 *   400: {
 *     INVALID_BODY: { data: ValidationData, issues: z.array(IssueSchema) }
 *   }
 * }`
 */
export type RouteThrowsSchemaMap = Record<
  number,
  RouteThrowSchema | RouteThrowsCodeSchemaMap
>;
/** What `.throws(...)` declares; the same as {@link RouteThrowsSchemaMap}. */
export type RouteThrowsSchema = RouteThrowsSchemaMap;

/**
 * The events of a streaming route: event name -> schema of its `data`.
 *
 * Example:
 * `{ progress: z.object({ percent: z.number() }), done: z.void() }`
 */
export type RouteStreamSchema = Record<string, z.ZodTypeAny>;

/** What the compiler says about a `.response()` status outside 200-299. */
export type NotASuccessStatus =
  "A response is 2xx: declare this status with .throws(), or send it as a Response";
/** What the compiler says about a `.throws()` status outside 400-499. */
export type NotAnErrorStatus =
  "Only 4xx statuses can be thrown: a 5xx is always answered with a generic 500";

/**
 * The argument type of `.response(schema)`: the schema itself, with every
 * status outside 200-299 turned into {@link NotASuccessStatus}, so a wrong key
 * is an error that says why.
 */
export type RouteResponseSchemaInput<TSchema> = TSchema extends z.ZodTypeAny
  ? TSchema
  : {
      [TStatus in keyof TSchema]: TStatus extends SuccessStatusCode
        ? TSchema[TStatus]
        : NotASuccessStatus;
    };

/**
 * The argument type of `.throws(schema)`: the map itself, with every status
 * outside 400-499 turned into {@link NotAnErrorStatus}.
 */
export type RouteThrowsSchemaInput<TSchema> = {
  [TStatus in keyof TSchema]: TStatus extends ErrorStatusCode
    ? TSchema[TStatus]
    : NotAnErrorStatus;
};

/**
 * Route-level schema contract used by `server.route().schema(...)`.
 *
 * Notes:
 * - `response` only accepts 2xx statuses
 * - `throws` only accepts 4xx statuses
 * - `throws` entries can define `issues` for sub-errors
 */
export type RouteSchema = {
  /**
   * Request body schema.
   *
   * Notes:
   * - Intended for non-GET routes.
   * - GET routes are blocked from declaring body schemas by the route builder.
   */
  body?: z.ZodTypeAny;
  /**
   * Query string schema.
   *
   * Example:
   * `query: z.object({ name: z.string(), page: z.coerce.number().default(1) })`
   */
  query?: z.ZodTypeAny;
  /**
   * Request headers schema.
   *
   * Example:
   * `headers: z.object({ authorization: z.string() })`
   */
  headers?: z.ZodTypeAny;
  /**
   * Success response schema declaration.
   *
   * Allowed shapes:
   * - Single schema: `response: z.object({...})`
   * - 2xx status map: `response: { 200: A, 201: B }`
   */
  response?: RouteResponseSchema;
  /**
   * Declares typed throwable error contracts (4xx only).
   *
   * Allowed shapes per status:
   * - Direct schema: `404: z.object({...})`
   * - Descriptor: `404: { data: z.object({...}), issues: z.array(...), message: "..." }`
   * - Code map: `422: { INVALID_NAME: { data: ..., message: "..." } }`
   *
   * Runtime behavior:
   * - Status must be 4xx
   * - Code is required when the status uses a code map
   * - Descriptor/code-map `message` is used as fallback only when no message is passed to `context.error(...)`
   */
  throws?: RouteThrowsSchema;
  /**
   * The events the route streams, declared by `.stream(...)`.
   *
   * Takes the place of `response`: a route has one or the other.
   */
  stream?: RouteStreamSchema;
  /**
   * Single-file upload contract declared by `.file(...)`.
   *
   * When present, the request body is parsed as `multipart/form-data` and the
   * file at `config.fieldName` (default `"file"`) is surfaced at `c.file`.
   * Any remaining form fields are validated against the `body` schema.
   */
  file?: FileConfig;
  /**
   * Multi-file upload contract declared by `.files(...)`.
   *
   * When present, the request body is parsed as `multipart/form-data` and all
   * files under `config.fieldName` (default `"files"`) are surfaced at `c.files`.
   * Any remaining form fields are validated against the `body` schema.
   */
  files?: FilesConfig;
};

/**
 * The payload of a route's success responses: the one schema's output, or
 * the union of every status's when the route declares a map.
 */
export type InferRouteResponsePayload<
  TResponse extends RouteResponseSchema | undefined,
> = TResponse extends z.ZodTypeAny
  ? z.infer<TResponse>
  : TResponse extends RouteResponseSchemaMap
    ? z.infer<TResponse[keyof TResponse & number]>
    : unknown;

/**
 * What a handler may return as is, without `c.response(...)`. The runtime
 * sends such a value as a 200, so with a map of statuses it's the 200's
 * payload, and `never` when the map has no 200: any other status goes
 * through `c.response({ status, data })`. Without `.response(...)`, anything.
 */
export type InferImplicitResponsePayload<
  TResponse extends RouteResponseSchema | undefined,
> = TResponse extends z.ZodTypeAny
  ? z.infer<TResponse>
  : TResponse extends RouteResponseSchemaMap
    ? 200 extends keyof TResponse
      ? z.infer<TResponse[200]>
      : never
    : unknown;

type InferThrowSchemaEntry<
  TThrows,
  TStatus extends number,
> = TThrows extends RouteThrowsSchema
  ? TStatus extends keyof TThrows & number
    ? TThrows[TStatus]
    : never
  : never;

type InferDataField<TData> = [TData] extends [void] | [undefined]
  ? { data?: TData }
  : { data: TData };

type InferIssueField<TIssues> = [TIssues] extends [void] | [undefined]
  ? { issues?: ApiErrorIssue[] }
  : { issues?: TIssues };

type InferThrowData<TThrowSchema> = TThrowSchema extends z.ZodTypeAny
  ? z.infer<TThrowSchema>
  : TThrowSchema extends RouteThrowDescriptor
    ? TThrowSchema["data"] extends z.ZodTypeAny
      ? z.infer<TThrowSchema["data"]>
      : void
    : never;

type InferThrowIssues<TThrowSchema> = TThrowSchema extends RouteThrowDescriptor
  ? TThrowSchema["issues"] extends z.ZodTypeAny
    ? z.infer<TThrowSchema["issues"]>
    : ApiErrorIssue[]
  : ApiErrorIssue[];

type InferThrowOptionsForStatus<TThrows, TStatus extends number> =
  InferThrowSchemaEntry<TThrows, TStatus> extends infer TEntry
    ? TEntry extends RouteThrowSchema
      ? InferDataField<InferThrowData<TEntry>> &
          InferIssueField<InferThrowIssues<TEntry>> & {
            status: TStatus;
            message?: string;
            headers?: Record<string, string>;
          }
      : TEntry extends RouteThrowsCodeSchemaMap
        ? {
            [TCode in keyof TEntry & string]: {
              status: TStatus;
              code: TCode;
              message?: string;
              headers?: Record<string, string>;
            } & InferDataField<InferThrowData<TEntry[TCode]>> &
              InferIssueField<InferThrowIssues<TEntry[TCode]>>;
          }[keyof TEntry & string]
        : never
    : never;

type InferThrowOptions<TThrows extends RouteThrowsSchema | undefined> =
  TThrows extends RouteThrowsSchema
    ? {
        [TStatus in keyof TThrows & number]: InferThrowOptionsForStatus<
          TThrows,
          TStatus
        >;
      }[keyof TThrows & number]
    : {
        status: ErrorStatusCode;
        code?: string;
        message?: string;
        data?: unknown;
        issues?: ApiErrorIssue[];
        headers?: Record<string, string>;
      };

/** What a streaming handler yields: one member per declared event. */
export type RouteStreamEvent<TStream extends RouteStreamSchema> = {
  [TEvent in keyof TStream & string]: Simplify<
    { event: TEvent } & InferDataField<z.infer<TStream[TEvent]>>
  >;
}[keyof TStream & string];

type ExpandUnion<TValue> = TValue extends unknown
  ? { [TKey in keyof TValue]: TValue[TKey] }
  : never;

type InferExplicitResponseOptions<
  TResponse extends RouteResponseSchema | undefined,
> = TResponse extends RouteResponseSchemaMap
  ? {
      [TStatus in keyof TResponse & number]: {
        status: TStatus;
        data: z.infer<TResponse[TStatus]>;
        code?: string;
        message?: string;
        issues?: ApiErrorIssue[];
        headers?: Record<string, string>;
      };
    }[keyof TResponse & number]
  : {
      status: SuccessStatusCode;
      data: InferRouteResponsePayload<TResponse>;
      code?: string;
      message?: string;
      issues?: ApiErrorIssue[];
      headers?: Record<string, string>;
    };

/**
 * The value `c.response(...)` builds; the runtime sends it with its status,
 * metadata and headers.
 */
// `TResponse` is never read: every `ExplicitRouteResponse` is assignable to
// every other. What a route may send is checked on `c.response(...)`'s
// argument instead; the parameter only names the contract the value was built
// for, in hovers.
export type ExplicitRouteResponse<
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- not read, see above
  TResponse extends RouteResponseSchema | undefined = undefined,
> = {
  readonly _kind: "explicit_route_response";
  readonly status: number;
  readonly data: unknown;
  readonly code?: string;
  readonly message?: string;
  readonly issues?: ApiErrorIssue[];
  readonly headers?: Record<string, string>;
};

/**
 * `c.json(payload, status?)` in a route handler: a 2xx payload goes out in
 * the success envelope, any other status as the raw payload.
 */
export type TypedJsonResponder<
  TResponse extends RouteResponseSchema | undefined,
> = TResponse extends RouteResponseSchemaMap
  ? <TStatus extends keyof TResponse & number>(
      payload: z.infer<TResponse[TStatus]>,
      status: TStatus,
      headers?: Record<string, string>,
    ) => Response
  : (
      payload: InferRouteResponsePayload<TResponse>,
      status?: number,
      headers?: Record<string, string>,
    ) => Response;

/**
 * `c.response({ status, data, code?, message?, issues?, headers? })`: a
 * response with an explicit status, typed by that status's schema.
 */
export type TypedRouteResponseFactory<
  TResponse extends RouteResponseSchema | undefined,
> = (
  /**
   * Explicit response shape used by `context.response(...)`.
   *
   * Example:
   * `context.response({ status: 200, data: user })`
   * `context.response({ status: 200, data: user, code: "USER_OK", message: "Fetched", issues: [] })`
   */
  response: InferExplicitResponseOptions<TResponse>,
) => ExplicitRouteResponse<TResponse>;

/**
 * `c.returns(payload)`: returns its argument unchanged. It only makes the
 * compiler check a value against what the handler may return as is.
 */
export type TypedImplicitReturn<
  TResponse extends RouteResponseSchema | undefined,
> = (
  payload: InferImplicitResponsePayload<TResponse>,
) => InferImplicitResponsePayload<TResponse>;

/**
 * `c.error({ status, code?, data?, message?, issues?, headers? })`: the
 * `ApiError` to throw, typed by the declared `throws` (any 4xx when nothing
 * is declared).
 */
export type TypedRouteErrorFactory<
  TThrows extends RouteThrowsSchema | undefined,
> = (
  /**
   * Creates a typed `ApiError` from an explicit error object.
   *
   * Example:
   * `context.error({ status: 404 })`
   * `context.error({ status: 422, code: "INVALID_INPUT", data: {...} })`
   */
  error: ExpandUnion<InferThrowOptions<TThrows>>,
) => ApiError<ApiErrorIssue>;

type InferFileContext<TSchema extends RouteSchema> = [TSchema["file"]] extends [
  FileConfig,
]
  ? TSchema["file"] extends { required: false }
    ? { file: UploadedFile | undefined }
    : { file: UploadedFile }
  : {};

type InferFilesContext<TSchema extends RouteSchema> = [
  TSchema["files"],
] extends [FilesConfig]
  ? { files: UploadedFile[] }
  : {};

type InferStreamContext<TSchema extends RouteSchema> = [
  TSchema["stream"],
] extends [RouteStreamSchema]
  ? {
      /**
       * Aborts when the stream is over: it ended, the client left, or the
       * server is closing. Hand it to whatever the handler waits for.
       */
      signal: AbortSignal;
    }
  : {};

/**
 * The context of a route handler: Hono's, with the validated request
 * (`c.body`, `c.query`, `c.headers`, `c.params`, `c.file`, `c.files`), the
 * procedures' contributions, the response and error helpers typed by the
 * route's schema, and the server's plugin fields.
 *
 * `c.json`, `c.body` and `c.error` replace Hono's members of the same name,
 * which is why this type isn't assignable to Hono's `Context`.
 *
 * @typeParam TSchema The method's schema contract.
 * @typeParam TParamsValue The validated params, merged across the route and its procedures.
 * @typeParam TProcedures What the procedures that run on this method contributed.
 * @typeParam TContextExtensions The plugin fields, refined by the method's effective config.
 */
export type RouteHandlerContext<
  TSchema extends RouteSchema,
  TParamsValue,
  TProcedures extends object = {},
  TContextExtensions extends object = {},
> = Omit<Context, "json" | "body" | "error"> &
  Simplify<{
    /**
     * Parsed and validated request body.
     */
    body: InferSchemaOr<TSchema["body"], unknown>;
    /**
     * Parsed and validated query string values.
     */
    query: InferSchemaOr<TSchema["query"], unknown>;
    /**
     * Parsed and validated request headers.
     */
    headers: InferSchemaOr<TSchema["headers"], unknown>;
    /**
     * Parsed and validated route params from dynamic path segments.
     */
    params: TParamsValue;
    /**
     * Contributions returned by applied procedures, keyed by the property
     * names they returned from their handlers.
     */
    procedures: TProcedures;
    /**
     * Sends a JSON response; a 2xx payload goes out in the success envelope.
     */
    json: TypedJsonResponder<TSchema["response"]>;
    /**
     * Returns its argument: checks a value against what the handler may
     * return as is.
     */
    returns: TypedImplicitReturn<TSchema["response"]>;
    /**
     * Creates explicit typed responses with metadata (`code`, `message`, `issues`).
     */
    response: TypedRouteResponseFactory<TSchema["response"]>;
    /**
     * Creates typed `ApiError` values based on declared `throws` schema.
     */
    error: TypedRouteErrorFactory<TSchema["throws"]>;
  }> &
  InferFileContext<TSchema> &
  InferFilesContext<TSchema> &
  InferStreamContext<TSchema> &
  TContextExtensions;
