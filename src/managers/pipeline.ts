/**
 * The per-request pipeline of one route, built once when the route
 * registers: plugin hooks, the body limit, the directory middlewares, the
 * around hooks, request validation, procedures and the handler.
 *
 * Every stage answers its own errors, so the handler this builds always
 * resolves to a response, the error envelope included, and a log line names
 * the stage that failed (`docs/development/architecture.md`, "A request,
 * start to finish").
 */
import type { Context } from "hono";
import type { ContentfulStatusCode, StatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { RouteSettings } from "../config/routes.js";
import {
  ApiError,
  isClientErrorStatus,
  normalizeThrown,
  type ApiErrorInit,
  type ThrownError,
} from "../errors/api.js";
import { enforceBodyLimit } from "../http/body-limit.js";
import {
  eventStreamHead,
  respondWithEvents,
  type OpenStreams,
} from "../http/event-stream.js";
import {
  buildApiJsonSuccessBody,
  createApiJsonErrorResponse,
  createThrownErrorResponse,
  isNullBodyStatus,
} from "../http/json-envelope.js";
import { requestIdLogSuffix } from "../http/request-id.js";
import { isZodObjectSchema } from "../schema/guards.js";
import {
  normalizeHeaders,
  validateRouteRequest,
  type RequestValidation,
  type ValidatedRequest,
} from "../schema/request.js";
import {
  checkThrownError,
  resolveDefaultThrowMessage,
} from "../schema/throws.js";
import type { RouteConfig } from "../types/config.js";
import type { AnyMiddlewareDefinition } from "../types/middleware.js";
import type {
  AnyAppliedRouteProcedure,
  AnyRouteProcedureDefinition,
} from "../types/procedure.js";
import type {
  RouteAroundHook,
  RouteBeforeValidationHook,
  RouteMethod,
} from "../types/route.js";
import type {
  ExplicitRouteResponse,
  RouteParamsSchema,
  RouteSchema,
  RouteThrowsSchema,
} from "../types/schema.js";
import { describeThrown, logError, logWarn } from "../utils/log.js";
import { once } from "../utils/memoize.js";

/**
 * What the pipeline reads of a route definition. Every `RouteDefinition` is
 * one, whatever its schema and plugin types.
 */
export type PipelineRouteDefinition = {
  method: RouteMethod;
  params?: RouteParamsSchema | undefined;
  schema?: RouteSchema | undefined;
  config?: RouteConfig<object> | undefined;
  beforeValidationHooks?:
    readonly RouteBeforeValidationHook<object>[] | undefined;
  aroundHooks?: readonly RouteAroundHook<object>[] | undefined;
  procedures?: readonly AnyAppliedRouteProcedure[] | undefined;
  /**
   * Typed by the route builder for the context its chain declares, which the
   * pipeline builds on Hono's as the request goes.
   */
  handle: (context: never) => unknown;
};

/** Everything {@link createRouteHandler} needs to know about a route. */
export type RouteHandlerOptions = {
  definition: PipelineRouteDefinition;
  /** `METHOD /path`, for messages. */
  route: string;
  /** The `throws` contract merged from the middlewares, procedures and route. */
  throws: RouteThrowsSchema | undefined;
  /** The directory middlewares that apply, outermost first. */
  middlewares: readonly AnyMiddlewareDefinition[];
  /** The route's config and body limit under the server's defaults as they are now. */
  settings: () => RouteSettings;
  /** The server's open event streams, which `close()` ends. */
  streams: OpenStreams;
};

/** Where in the pipeline an error was thrown, for the log line and the 500. */
const PIPELINE_STAGES = {
  hook: {
    label: "HookError",
    message: "An error occurred in a plugin.",
  },
  middleware: {
    label: "MiddlewareError",
    message: "An error occurred in a middleware.",
  },
  validation: {
    label: "SchemaError",
    message: "An error occurred while validating the request.",
  },
  procedure: {
    label: "ProcedureError",
    message: "An error occurred in a route procedure.",
  },
  handler: {
    label: "RouteError",
    message: "An error occurred in the handler.",
  },
} as const;

type PipelineStage = keyof typeof PIPELINE_STAGES;

/**
 * Answers what `stage` threw on one request, checked against `contract`:
 * the `throws` the error is held to, `undefined` for none.
 */
type RespondToThrown = (
  context: Context,
  error: unknown,
  stage: PipelineStage,
  contract: RouteThrowsSchema | undefined,
) => Promise<Response>;

/**
 * Throws a returned `c.error(...)`. The types refuse returning one from most
 * places, but untyped code still can, and a guard that returns its error
 * instead of throwing it must not let the request through.
 */
function throwIfError(result: unknown): void {
  if (result instanceof ApiError) {
    throw result;
  }
}

/**
 * Makes the function that turns anything a hook, middleware, procedure or
 * handler threw into the response.
 *
 * A 5xx (including a plain `Error`) is logged with its stack and answered
 * with a generic 500, so internals never reach the client. A 4xx is sent as
 * the error envelope. One the contract doesn't list keeps its status, since a
 * missing post isn't a server error, but loses its data and issues, which
 * nothing has declared fit to send; it is reported once. One whose data or
 * issues break its declaration, and a thrown status that is neither 4xx nor
 * 5xx, are the server's mistake: logged, and answered like a 5xx.
 */
function createErrorResponder(method: string, route: string): RespondToThrown {
  const reportUndeclared = createUndeclaredReporter(route);

  const respondWithServerError = (
    context: Context,
    error: unknown,
    thrown: ThrownError,
    stage: PipelineStage,
    violation?: { reason: string; issues?: readonly unknown[] },
  ): Response => {
    const { label, message } = PIPELINE_STAGES[stage];
    const code =
      thrown.code ?? (thrown.status >= 500 ? "INTERNAL_ERROR" : "API_ERROR");
    logError(
      `[${label}] ${method} ${context.req.path} -> ${thrown.status} ${code}${requestIdLogSuffix(context)}`,
      violation === undefined
        ? describeThrown(error)
        : {
            violation: violation.reason,
            ...(violation.issues !== undefined && {
              issues: violation.issues,
            }),
            error: describeThrown(error),
          },
    );
    return createApiJsonErrorResponse(500, {
      code: "INTERNAL_ERROR",
      message,
    });
  };

  return async (context, error, stage, contract) => {
    const thrown = normalizeThrown(error);
    if (thrown.status >= 500) {
      return respondWithServerError(context, error, thrown, stage);
    }
    if (!isClientErrorStatus(thrown.status)) {
      return respondWithServerError(context, error, thrown, stage, {
        reason: "Only a 4xx status can be thrown.",
      });
    }

    const check = await checkThrownError(contract, thrown);
    switch (check.kind) {
      case "declared":
        return createThrownErrorResponse(thrown);
      case "undeclared": {
        reportUndeclared(thrown.status, thrown.code);
        const { data: _data, issues: _issues, ...withoutPayload } = thrown;
        return createThrownErrorResponse(withoutPayload);
      }
      case "violation":
        return respondWithServerError(context, error, thrown, stage, check);
    }
  };
}

/**
 * Warns about each undeclared error of a route once: it's a gap in the
 * contract, not a failure of the request that happened to meet it.
 */
function createUndeclaredReporter(
  route: string,
): (status: number, code: string | undefined) => void {
  const reported = new Set<string>();
  return (status, code) => {
    const error = code === undefined ? String(status) : `${status} ${code}`;
    if (reported.has(error)) {
      return;
    }
    reported.add(error);
    logWarn(
      `[UndeclaredError] ${route} -> ${error} isn't in a .throws() of the route, its procedures or its middleware, so it was sent without its data and generated clients don't know it.`,
    );
  };
}

/**
 * One params schema out of a route's and its procedures', layered in that
 * order: later shapes override the keys of earlier ones. Mixing needs every
 * one of them to be a `z.object(...)`.
 */
function mergeParamsSchemas(
  schemas: ReadonlyArray<RouteParamsSchema | undefined>,
  route: string,
): RouteParamsSchema | undefined {
  const defined = schemas.filter((schema) => schema !== undefined);
  if (defined.length <= 1) {
    return defined[0];
  }

  const shape: z.ZodRawShape = {};
  for (const schema of defined) {
    if (!isZodObjectSchema(schema)) {
      throw new Error(
        `${route}: route and procedure params schemas must be z.object(...) when mixed on a single route.`,
      );
    }
    Object.assign(shape, schema.shape);
  }
  return z.object(shape);
}

/** The procedures of a route that run for its method, in attachment order. */
export function activeProcedures(definition: {
  method: RouteMethod;
  procedures?: readonly AnyAppliedRouteProcedure[] | undefined;
}): AnyAppliedRouteProcedure[] {
  return (definition.procedures ?? []).filter(
    ({ applyOnMethods }) =>
      !applyOnMethods || applyOnMethods.includes(definition.method),
  );
}

/** Hooks in the order they run: lower `order` first, ties as added. */
function sortByOrder<THook extends { order?: number }>(
  hooks: readonly THook[] | undefined,
): THook[] {
  return [...(hooks ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/**
 * Executes a single procedure's handler with its use-site config as
 * `c.config`, and merges what it returns into `c.procedures`.
 *
 * The procedure sees the route's validated `c.params` (merged with every
 * procedure's params schema) and what earlier procedures contributed.
 */
async function runProcedure(
  context: Context,
  procedure: AnyRouteProcedureDefinition,
  contributions: Record<string, unknown>,
): Promise<void> {
  Object.assign(context, { config: procedure.config });
  try {
    // Typed for the context its chain declares, which the pipeline has built.
    const result: unknown = await procedure.handler(context as never);
    throwIfError(result);
    if (typeof result === "object" && result !== null) {
      Object.assign(contributions, result);
    }
  } finally {
    // The config is the procedure's own; nothing after it sees it.
    Reflect.deleteProperty(context, "config");
  }
}

/**
 * `c.headers` of a route that declares none: every header as sent. Built when
 * it's first read, because copying them all is wasted on most handlers.
 */
function exposeAllHeaders(context: Context): void {
  const { headers } = context.req.raw;
  let all: unknown;
  Object.defineProperty(context, "headers", {
    configurable: true,
    enumerable: true,
    get: () => (all ??= normalizeHeaders(headers)),
    set: (value: unknown) => {
      all = value;
    },
  });
}

/** Whether a handler's result came from `c.response(...)`. */
function isExplicitRouteResponse(
  value: unknown,
): value is ExplicitRouteResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "_kind" in value &&
    value._kind === "explicit_route_response"
  );
}

/** Sends a body as JSON with a status and, optionally, headers. */
type JsonSender = (
  body: unknown,
  status: number,
  headers?: Record<string, string>,
) => Response;

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status <= 299;
}

/**
 * Sends JSON through Hono's own `c.json` and `c.body`, taken before the route
 * puts the request body on `c.body`: headers a middleware set with
 * `c.header()` go with the response. A 204, 205 or 304 has no body.
 */
function honoJsonSender(context: Context): JsonSender {
  const json = context.json.bind(context);
  const empty = context.body.bind(context);
  // Hono types a status as its union of known codes; a route's statuses come
  // from the app as plain numbers.
  return (body, status, headers) =>
    isNullBodyStatus(status)
      ? empty(null, status as StatusCode, headers)
      : json(body, status as ContentfulStatusCode, headers);
}

/** `c.json` for a route: a 2xx payload in the success envelope, any other as it is. */
function envelopedJson(send: JsonSender) {
  return (
    payload: unknown,
    status = 200,
    headers?: Record<string, string>,
  ): Response =>
    send(
      isSuccessStatus(status)
        ? buildApiJsonSuccessBody(payload, status)
        : payload,
      status,
      headers,
    );
}

/**
 * Builds the handler Hono calls for one route and method.
 *
 * Whatever the route does, it resolves to a response: each stage turns its
 * own errors into one ({@link createErrorResponder}), and a thrown or
 * returned `c.error(...)` is the error envelope.
 */
export function createRouteHandler({
  definition,
  route,
  throws,
  middlewares,
  settings,
  streams,
}: RouteHandlerOptions): (context: Context) => Promise<Response> {
  const procedures = activeProcedures(definition);
  // Procedure params come first, the route's last, so its keys win. Every
  // procedure's count, not only the ones that run for this method: path
  // params are on the URL either way (`InferMergedParamsValue`).
  const paramsSchema = mergeParamsSchemas(
    [
      ...(definition.procedures ?? []).map(
        ({ procedure }) => procedure.paramsSchema,
      ),
      definition.params,
    ],
    route,
  );
  // A route that declares nothing may throw any 4xx, and stays that way when
  // a procedure or middleware it runs with declares its own.
  const routeThrows = definition.schema?.throws ? throws : undefined;
  const contractOf = (source: { throws?: RouteThrowsSchema }) =>
    source.throws ? throws : routeThrows;
  const beforeValidationHooks = sortByOrder(definition.beforeValidationHooks);
  const aroundHooks = sortByOrder(definition.aroundHooks);
  const respond = createErrorResponder(definition.method.toUpperCase(), route);
  // Typed for the context the route's chain declares, which the pipeline
  // builds on Hono's before the handler runs.
  const handle = definition.handle as (context: Context) => unknown;

  // The parts of the context that depend only on the route.
  const routeContext = {
    /** `c.error`: an error without a message gets the declared one. */
    error: (init: ApiErrorInit<unknown>) => {
      const message =
        init.message ??
        resolveDefaultThrowMessage(throws, init.status, init.code);
      return new ApiError<unknown>({
        ...init,
        ...(message !== undefined && { message }),
      });
    },
    /** `c.response`, sent with its status, code and headers. */
    response: (
      response: Omit<ExplicitRouteResponse, "_kind">,
    ): ExplicitRouteResponse => ({
      ...response,
      _kind: "explicit_route_response",
    }),
    /** `c.returns`: only there to type a payload. */
    returns: (payload: unknown) => payload,
  };

  /**
   * Puts the validated request and the responders on the context.
   *
   * @returns Hono's JSON sender, for the handler's result.
   */
  const decorate = (
    context: Context,
    request: ValidatedRequest,
  ): JsonSender => {
    const send = honoJsonSender(context);
    Object.assign(context, {
      json: envelopedJson(send),
      body: request.body,
      query: request.query,
      params: request.params,
      response: routeContext.response,
      returns: routeContext.returns,
    });
    if (definition.schema?.headers) {
      Object.assign(context, { headers: request.headers });
    } else {
      exposeAllHeaders(context);
    }
    if (definition.schema?.file) {
      Object.assign(context, { file: request.file });
    }
    if (definition.schema?.files) {
      Object.assign(context, { files: request.files ?? [] });
    }
    return send;
  };

  /** Sends what the handler returned, as `c.response(...)` says or as a 200. */
  const sendResult = (send: JsonSender, result: unknown): Response => {
    if (!isExplicitRouteResponse(result)) {
      return send(buildApiJsonSuccessBody(result, 200), 200);
    }
    const { data, status, code, message, issues, headers } = result;
    return send(
      buildApiJsonSuccessBody(data, status, code, message, issues),
      status,
      headers,
    );
  };

  /** Validation, procedures and the handler. */
  const runRoute = async (context: Context): Promise<Response> => {
    let request: RequestValidation;
    try {
      request = await validateRouteRequest(
        context,
        definition.schema,
        paramsSchema,
      );
    } catch (error) {
      return respond(context, error, "validation", routeThrows);
    }
    if (!request.ok) {
      return request.response;
    }
    const send = decorate(context, request.data);

    const contributions: Record<string, unknown> = {};
    Object.assign(context, { procedures: contributions });
    for (const { procedure } of procedures) {
      try {
        await runProcedure(context, procedure, contributions);
      } catch (error) {
        return respond(context, error, "procedure", contractOf(procedure));
      }
    }

    const events = definition.schema?.stream;
    if (events) {
      // Hono answers HEAD with the GET route and drops the body, so nothing
      // would ever read the stream, or end it.
      if (context.req.method === "HEAD") {
        return eventStreamHead();
      }
      const controller = streams.open(context.req.raw);
      Object.assign(context, { signal: controller.signal });
      return respondWithEvents({
        handle: () => handle(context),
        events,
        controller,
        toErrorResponse: (error) =>
          respond(context, error, "handler", routeThrows),
      });
    }

    try {
      const result = await handle(context);
      if (result instanceof Response) {
        return result;
      }
      throwIfError(result);
      // Inside the `try`: a result JSON can't hold (a BigInt, a cycle) fails here.
      return sendResult(send, result);
    } catch (error) {
      return respond(context, error, "handler", routeThrows);
    }
  };

  /** {@link runRoute} inside the plugins' around hooks, outermost first. */
  const runAroundHooks = async (
    context: Context,
    config: RouteConfig<object>,
  ): Promise<Response> => {
    const dispatch = (index: number): Promise<Response> => {
      const hook = aroundHooks[index];
      return hook
        ? hook.run(
            context,
            config,
            once(() => dispatch(index + 1)),
          )
        : runRoute(context);
    };
    try {
      return await dispatch(0);
    } catch (error) {
      return respond(context, error, "hook", routeThrows);
    }
  };

  /**
   * The directory middlewares around the rest, outermost first. Each gets its
   * own `next`, run once: calling it twice, or awaiting it without returning
   * its response (the Hono habit), still runs the rest of the chain once.
   */
  const runMiddlewares = (
    context: Context,
    config: RouteConfig<object>,
  ): Promise<Response> => {
    const dispatch = async (index: number): Promise<Response> => {
      const middleware = middlewares[index];
      if (!middleware) {
        return runAroundHooks(context, config);
      }
      const next = once(() => dispatch(index + 1));
      try {
        // Typed for the context its chain declares, which the pipeline has built.
        const result: unknown = await middleware.handle(context as never, next);
        if (result instanceof Response) {
          return result;
        }
        throwIfError(result);
        // A middleware that returned nothing passes on what `next()` gave it,
        // or, if it never called `next()`, lets the chain continue once.
        return await next();
      } catch (error) {
        return respond(context, error, "middleware", contractOf(middleware));
      }
    };
    return dispatch(0);
  };

  /**
   * Runs the plugins' hooks first, so what they add (`c.auth`) is there for
   * every middleware: `MiddlewareHandlerContext` claims plugin refinements,
   * which only holds once the hooks have run.
   */
  const runPipeline = async (context: Context): Promise<Response> => {
    const { config, bodyLimit } = settings();

    try {
      for (const hook of beforeValidationHooks) {
        const answer: unknown = await hook.run(context, config);
        if (answer instanceof Response) {
          return answer;
        }
        throwIfError(answer);
      }
    } catch (error) {
      return respond(context, error, "hook", routeThrows);
    }

    // After the hooks, so a rejected (unauthenticated, rate-limited)
    // request is answered without reading its body at all.
    const tooLarge = await enforceBodyLimit(context, bodyLimit);
    if (tooLarge) {
      return tooLarge;
    }

    // Before the middlewares, since they throw it too.
    Object.assign(context, { error: routeContext.error });
    return runMiddlewares(context, config);
  };

  return async (context) => {
    const response = await runPipeline(context);
    // Through Hono's setter, which adds what was set on `c.res` along the way
    // (the rate limiter's headers) to the response, whichever stage made it.
    context.res = response;
    return context.res;
  };
}
