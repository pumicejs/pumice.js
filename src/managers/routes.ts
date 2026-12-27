import { readdir } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { mergeRouteConfig } from "../config/routes.js";
import { filePathToUrlPath } from "../parser.js";
import type { RouteDefinition } from "../types/route.js";
import type { RouteConfig } from "../types/config.js";
import type {
  RouteParamsSchema,
  RouteSchema,
  RouteThrowsSchema,
} from "../types/schema.js";
import type {
  AnyAppliedRouteProcedure,
  AnyRouteProcedureDefinition,
} from "../types/procedure.js";
import type { AnyMiddlewareDefinition } from "../types/middleware.js";
import {
  buildApiErrorResponse,
  createApiError,
  createExplicitRouteResponse,
  normalizeHandlerSuccessResult,
  normalizeHandlerThrownError,
  normalizeHeaders,
  validateRouteRequest,
  validateRouteThrownError,
} from "../schema/runtime.js";
import { isZodObjectSchema } from "../schema/guards.js";
import { ApiError, getStatusMessage } from "../errors/api.js";
import { enforceBodyLimit, resolveBodyLimit } from "../http/body-limit.js";
import {
  assertStreamSchema,
  eventStreamHead,
  OpenStreams,
  respondWithEvents,
} from "../http/event-stream.js";
import { requestIdLogSuffix } from "../http/request-id.js";
import { callStackFilePaths } from "../utils/call-site.js";
import { logInfo } from "../utils/log.js";
import { memoizeByObject } from "../utils/memoize.js";
import {
  appendClientManifestRoute,
  finalizeClientManifest,
  type ClientManifest,
  type ClientManifestJsonSchema,
  type ClientManifestRoutesByPath,
  type FinalizeClientManifestOptions,
} from "../client-manifest.js";
import {
  manifestModels,
  serializeModels,
  type ManifestModels,
} from "../schema/json-schema.js";
import { ModelRegistry } from "../schema/models.js";
import { mergeThrows, resolveDefaultThrowMessage } from "../schema/throws.js";
import type { ModelDefinition } from "../types/model.js";

type SupportedExtension = ".js" | ".mjs" | ".cjs" | ".ts" | ".mts" | ".cts";
type ContextErrorInit = {
  code?: string;
  data?: unknown;
  message?: string;
  issues?: unknown[];
  headers?: Record<string, string>;
};

const SUPPORTED_EXTENSIONS: ReadonlySet<SupportedExtension> = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
]);

/**
 * Produces a single params schema by layering each source's `shape` on top of
 * the previous one. Later entries override keys from earlier ones.
 *
 * All inputs must be `z.object(...)` schemas — throws otherwise.
 */
function mergeOrderedParamsSchemas(
  schemas: ReadonlyArray<RouteParamsSchema | undefined>,
): RouteParamsSchema | undefined {
  const defined = schemas.filter(
    (schema): schema is RouteParamsSchema => schema !== undefined,
  );

  if (defined.length === 0) {
    return undefined;
  }

  if (defined.length === 1) {
    return defined[0];
  }

  const combinedShape: Record<string, z.ZodTypeAny> = {};
  for (const schema of defined) {
    if (!isZodObjectSchema(schema)) {
      throw new Error(
        "Route and procedure params schemas must be z.object(...) when mixed on a single route.",
      );
    }
    Object.assign(combinedShape, schema.shape);
  }

  return z.object(combinedShape);
}

function procedureAppliesToMethod(
  applied: AnyAppliedRouteProcedure,
  method: string,
): boolean {
  const methods = applied.applyOnMethods;
  if (!methods) {
    return true;
  }
  return methods.includes(method as never);
}

/** The procedures of a route that run for its method, in attachment order. */
function activeProcedures(definition: {
  method: string;
  procedures?: readonly AnyAppliedRouteProcedure[];
}): AnyAppliedRouteProcedure[] {
  return (definition.procedures ?? []).filter((applied) =>
    procedureAppliesToMethod(applied, definition.method),
  );
}

function isDynamicSegment(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]");
}

/**
 * True for file basenames that declare a middleware scope:
 * `middleware.{ts,js,...}` or any `*.mw.{ts,js,...}`.
 */
function isMiddlewareFile(filePath: string): boolean {
  const fileName = filePath.replaceAll("\\", "/").split("/").at(-1) ?? filePath;
  const extension = extname(fileName);

  if (!SUPPORTED_EXTENSIONS.has(extension as SupportedExtension)) {
    return false;
  }

  const baseName = fileName.slice(0, -extension.length);
  return baseName === "middleware" || baseName.endsWith(".mw");
}

/**
 * Normalizes a directory path for keying in the middleware map. Converts
 * backslashes to forward slashes and strips a trailing slash.
 */
function normalizeDirPath(dirPath: string): string {
  const normalized = dirPath.replaceAll("\\", "/");
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/**
 * Walks upward from `routeFilePath`'s directory to `rootDirPath`, collecting
 * middlewares registered in any ancestor directory. Returns outermost-first
 * (rootDir) → innermost-last so the execution order naturally matches the
 * file tree.
 */
function collectAncestorMiddlewares(
  routeFilePath: string,
  rootDirPath: string,
  middlewaresByDir: ReadonlyMap<string, AnyMiddlewareDefinition[]>,
): AnyMiddlewareDefinition[] {
  const normalizedRoot = normalizeDirPath(rootDirPath);
  const collected: AnyMiddlewareDefinition[][] = [];

  let currentDir = normalizeDirPath(dirname(routeFilePath));
  while (true) {
    const directoryMiddlewares = middlewaresByDir.get(currentDir);
    if (directoryMiddlewares && directoryMiddlewares.length > 0) {
      collected.push(directoryMiddlewares);
    }
    if (currentDir === normalizedRoot) {
      break;
    }
    const parentDir = normalizeDirPath(dirname(currentDir));
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  // `collected` is innermost-first; reverse for outer-first execution.
  return collected.reverse().flat();
}

/**
 * Registers routes so static segments beat dynamic ones at the same depth.
 *
 * Without this, discovery of `/users/[id]/route.ts` and `/users/me/route.ts`
 * loads `[id]` first (ASCII `[` < `m`); Hono's router then matches `/users/:id`
 * before `/users/me` for a request to `/users/me`. Comparing segment-by-segment
 * and ordering dynamic `[x]` segments after any static peer fixes this.
 */
function compareRouteFilePaths(filePathA: string, filePathB: string): number {
  const segmentsA = filePathA.replaceAll("\\", "/").split("/").filter(Boolean);
  const segmentsB = filePathB.replaceAll("\\", "/").split("/").filter(Boolean);
  const sharedLength = Math.min(segmentsA.length, segmentsB.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const segmentA = segmentsA[index]!;
    const segmentB = segmentsB[index]!;

    if (segmentA === segmentB) {
      continue;
    }

    const dynamicA = isDynamicSegment(segmentA);
    const dynamicB = isDynamicSegment(segmentB);

    if (dynamicA !== dynamicB) {
      return dynamicA ? 1 : -1;
    }

    return segmentA.localeCompare(segmentB);
  }

  return segmentsA.length - segmentsB.length;
}

/** Where in the pipeline an error was thrown, for the log line and the 500. */
const PIPELINE_STAGES = {
  procedure: {
    label: "ProcedureError",
    message: "An error occurred in a route procedure.",
  },
  handler: {
    label: "RouteError",
    message: "An error occurred in the handler.",
  },
  middleware: {
    label: "MiddlewareError",
    message: "An error occurred in a middleware.",
  },
  hook: {
    label: "HookError",
    message: "An error occurred in a plugin.",
  },
} as const;

/**
 * Turns anything a procedure, handler or middleware threw into the response.
 *
 * A 5xx (including a plain `Error`) is logged with its stack and answered
 * with a generic 500, so internals never reach the client. A 4xx is sent as
 * the error envelope. One the `throws` contract doesn't list keeps its status,
 * since a missing post isn't a server error, but loses its data and issues,
 * which nothing has declared fit to send; `reportUndeclared` hears of it.
 */
async function respondToThrown(
  error: unknown,
  stage: keyof typeof PIPELINE_STAGES,
  context: Context,
  method: string,
  throws: RouteThrowsSchema | undefined,
  reportUndeclared: ReportUndeclared,
): Promise<Response> {
  const normalizedError = normalizeHandlerThrownError(error);

  if (normalizedError.status >= 500) {
    const { label, message } = PIPELINE_STAGES[stage];
    const originalError =
      error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : error;

    console.error(
      `[${label}] ${method} ${context.req.path} -> ${normalizedError.status} ${normalizedError.code ?? "INTERNAL_ERROR"}${requestIdLogSuffix(context)}`,
      originalError,
    );
    return buildApiErrorResponse({
      status: 500,
      code: "INTERNAL_ERROR",
      message,
    });
  }

  const throwValidation = await validateRouteThrownError(
    throws,
    normalizedError,
  );
  if (!throwValidation.ok) {
    return throwValidation.response;
  }

  if (!throwValidation.declared) {
    reportUndeclared(normalizedError.status, normalizedError.code);
    return buildApiErrorResponse({
      ...normalizedError,
      data: undefined,
      issues: undefined,
    });
  }

  return buildApiErrorResponse(normalizedError);
}

type ReportUndeclared = (status: number, code: string | undefined) => void;

/**
 * Warns about each undeclared error of a route once: it's a gap in the
 * contract, not a failure of the request that happened to meet it.
 */
function createUndeclaredReporter(route: string): ReportUndeclared {
  const reported = new Set<string>();
  return (status, code) => {
    const error = code === undefined ? String(status) : `${status} ${code}`;
    if (reported.has(error)) {
      return;
    }
    reported.add(error);
    console.warn(
      `[UndeclaredError] ${route} -> ${error} isn't in a .throws() of the route, its procedures or its middleware, so it was sent without its data and generated clients don't know it.`,
    );
  };
}

/**
 * Executes a single procedure's handler, injecting the use-site config, and
 * merges any returned contributions into the accumulated `c.procedures` bag.
 *
 * The procedure sees the same `context.params` object used by the route
 * handler (already validated against the merged params schema) plus its own
 * `context.config` set for this invocation.
 */
async function runProcedure(
  context: Context,
  procedure: AnyRouteProcedureDefinition,
  contributions: Record<string, unknown>,
): Promise<void> {
  const previousConfig = (context as unknown as { config?: unknown }).config;
  (context as unknown as { config: unknown }).config = procedure.config;

  try {
    const result = await procedure.handler(context as never);
    if (result && typeof result === "object") {
      Object.assign(contributions, result);
    }
  } finally {
    if (previousConfig === undefined) {
      delete (context as unknown as { config?: unknown }).config;
    } else {
      (context as unknown as { config: unknown }).config = previousConfig;
    }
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

export class RouteManager {
  public readonly cache = new Map<string, string>();
  public readonly routeDescriptions = new Map<string, string>();
  private readonly clientManifestRoutesByPath: ClientManifestRoutesByPath =
    new Map();
  /** The declared models; every route schema is serialized against them. */
  private readonly models = new ModelRegistry();
  /** The models' bodies, serialized on first use once every model is declared. */
  private modelBodies?: Record<string, ClientManifestJsonSchema>;
  /** The models each side of a route schema may point at, found with the bodies. */
  private manifestModels?: ManifestModels;
  private readonly basePathSegments: string[];
  private currentRouteFilePath: string | null = null;
  private currentMiddlewareFilePath: string | null = null;
  /** Every route and middleware file discovery imports, as absolute paths. */
  private readonly discoveredFilePaths = new Set<string>();
  private defaultRouteConfig: RouteConfig<object> = {};
  /** The event streams under way; the server ends them when it closes. */
  public readonly streams = new OpenStreams();
  /** Middlewares registered during file-system discovery, keyed by directory. */
  private readonly middlewaresByDir = new Map<
    string,
    AnyMiddlewareDefinition[]
  >();

  public constructor(
    private readonly app: Hono,
    private readonly rootDirPath: string,
    private readonly basePath: string = "routes",
    options: { defaultRouteConfig?: RouteConfig<object> } = {},
  ) {
    this.defaultRouteConfig = options.defaultRouteConfig ?? {};
    this.basePathSegments = this.basePath
      .replaceAll("\\", "/")
      .split("/")
      .filter((segment) => segment.length > 0);
  }

  public setDefaultRouteConfig(config: RouteConfig<object> | undefined): void {
    this.defaultRouteConfig = config ?? {};
  }

  /**
   * Declares models for the manifests. Route schemas are serialized when the
   * route registers, so models come first: this throws once any route has.
   */
  public declareModels(
    definitions: readonly ModelDefinition[],
    where: string,
  ): void {
    if (this.clientManifestRoutesByPath.size > 0) {
      throw new Error(
        `${where}: declare models before routes load (${definitions.map((definition) => definition.name).join(", ")} came after the first route).`,
      );
    }
    this.models.add(definitions, where);
    this.modelBodies = undefined;
    this.manifestModels = undefined;
  }

  public async registerDiscovered(): Promise<string[]> {
    const files = await this.walkFiles(resolve(this.rootDirPath));
    const discoverableFiles = files.filter((filePath) =>
      this.isRouteFile(filePath),
    );
    const middlewareFiles = discoverableFiles
      .filter(isMiddlewareFile)
      .sort(compareRouteFilePaths);
    const routeFiles = discoverableFiles
      .filter((filePath) => !isMiddlewareFile(filePath))
      .sort(compareRouteFilePaths);

    this.cache.clear();
    this.clientManifestRoutesByPath.clear();
    this.middlewaresByDir.clear();
    this.discoveredFilePaths.clear();
    for (const filePath of discoverableFiles) {
      this.discoveredFilePaths.add(filePath);
    }

    // Middlewares are loaded first so ancestor lookups succeed when route
    // files import and register themselves synchronously below.
    for (const middlewareFilePath of middlewareFiles) {
      this.currentMiddlewareFilePath = middlewareFilePath;
      await import(pathToFileURL(middlewareFilePath).href);
    }
    this.currentMiddlewareFilePath = null;

    for (const routeFilePath of routeFiles) {
      this.currentRouteFilePath = routeFilePath;
      await import(pathToFileURL(routeFilePath).href);
    }

    this.currentRouteFilePath = null;

    return [...this.cache.values()];
  }

  /**
   * Called by the middleware builder during middleware-file discovery.
   * Binds the definition to the directory of the current middleware file.
   */
  public addMiddlewareFromCurrentFile(
    definition: AnyMiddlewareDefinition,
  ): void {
    const middlewareFilePath = this.resolveRegisteringFile(
      this.currentMiddlewareFilePath,
    );
    if (!middlewareFilePath) {
      throw new Error(
        "server.middleware() can only be called while middleware files are being loaded.",
      );
    }

    const directoryKey = normalizeDirPath(dirname(middlewareFilePath));
    const existing = this.middlewaresByDir.get(directoryKey);
    const enriched: AnyMiddlewareDefinition = {
      ...definition,
      sourceFilePath: middlewareFilePath,
    };

    if (existing) {
      existing.push(enriched);
    } else {
      this.middlewaresByDir.set(directoryKey, [enriched]);
    }

    logInfo(
      `Registered middleware from ${relative(this.rootDirPath, middlewareFilePath)}${
        definition.description ? ` (${definition.description})` : ""
      }`,
    );
  }

  public add<
    TSchema extends RouteSchema,
    TParamsSchema extends RouteParamsSchema | undefined = undefined,
    TContextExtensions extends object = {},
    TRouteConfigExtensions extends object = {},
  >(
    filePath: string,
    definition: RouteDefinition<
      TSchema,
      TParamsSchema,
      TContextExtensions,
      TRouteConfigExtensions
    >,
  ): string {
    const routePath =
      this.cache.get(filePath) ??
      filePathToUrlPath(relative(this.rootDirPath, filePath), {
        basePath: this.basePath,
      });

    const ancestorMiddlewares = collectAncestorMiddlewares(
      filePath,
      this.rootDirPath,
      this.middlewaresByDir,
    );
    const route = `${definition.method.toUpperCase()} ${routePath}`;
    assertStreamSchema(definition.schema, route);
    const throws = mergeThrows(
      [
        ...ancestorMiddlewares.map((middleware) => middleware.throws),
        ...activeProcedures(definition).map(
          (applied) => applied.procedure.throws,
        ),
        definition.schema?.throws,
      ],
      route,
      this.getManifestModels(),
    );
    const wrappedHandler = this.createValidatedHandler(
      definition,
      throws,
      route,
      ancestorMiddlewares,
    );

    if (definition.method === "any") {
      this.app.all(routePath, wrappedHandler);
    } else {
      this.app.on(definition.method.toUpperCase(), routePath, wrappedHandler);
    }

    if (definition.description) {
      this.routeDescriptions.set(route, definition.description);
    }

    if (!this.cache.has(filePath)) {
      this.cache.set(filePath, routePath);
    }

    appendClientManifestRoute(this.clientManifestRoutesByPath, {
      rootDirPath: this.rootDirPath,
      routeFilePath: filePath,
      urlPath: routePath,
      defaultRouteConfig: this.defaultRouteConfig,
      definition: throws
        ? { ...definition, schema: { ...definition.schema, throws } }
        : definition,
      models: this.getManifestModels(),
    });

    logInfo(`Registered ${route}`);

    return routePath;
  }

  /**
   * JSON-serializable manifest of every registered route, grouped by path:
   * path-level params and a per-HTTP-method map (merged config, descriptors,
   * Zod contracts as JSON Schema for client codegen), plus every declared
   * model.
   */
  public getClientManifest(
    options?: FinalizeClientManifestOptions,
  ): ClientManifest {
    return finalizeClientManifest(
      this.defaultRouteConfig,
      this.clientManifestRoutesByPath,
      this.getModelBodies(),
      options,
    );
  }

  private getModelBodies(): Record<string, ClientManifestJsonSchema> {
    this.modelBodies ??= serializeModels(this.models);
    return this.modelBodies;
  }

  private getManifestModels(): ManifestModels {
    this.manifestModels ??= manifestModels(this.models, this.getModelBodies());
    return this.manifestModels;
  }

  private createValidatedHandler<
    TSchema extends RouteSchema,
    TParamsSchema extends RouteParamsSchema | undefined = undefined,
    TContextExtensions extends object = {},
    TRouteConfigExtensions extends object = {},
  >(
    definition: RouteDefinition<
      TSchema,
      TParamsSchema,
      TContextExtensions,
      TRouteConfigExtensions
    >,
    throws: RouteThrowsSchema | undefined,
    route: string,
    middlewares: readonly AnyMiddlewareDefinition[] = [],
  ) {
    const appliedProcedures = definition.procedures ?? [];
    const runningProcedures = activeProcedures(definition);
    const reportUndeclared = createUndeclaredReporter(route);
    // A route that declares nothing may throw any 4xx, and stays that way when
    // a procedure or middleware it runs with declares its own.
    const routeThrows = definition.schema?.throws ? throws : undefined;
    const mergedParamsSchema = mergeOrderedParamsSchemas([
      // Procedure params come first; route params LAST so route keys win.
      ...appliedProcedures.map((applied) => applied.procedure.paramsSchema),
      definition.params,
    ]);

    const sortedHooks = [...(definition.beforeValidationHooks ?? [])].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );

    const sortedAroundHooks = [...(definition.aroundHooks ?? [])].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );

    const method = definition.method.toUpperCase();

    /** `c.error`: an error without a message gets the declared one. */
    const createDeclaredError = (
      error: { status: number } & ContextErrorInit,
    ) =>
      createApiError({
        ...error,
        message:
          error.message ??
          resolveDefaultThrowMessage(throws, error.status, error.code),
      } as never);

    const runPostHookPipeline = async (context: Context): Promise<Response> => {
      const requestValidation = await validateRouteRequest(
        context,
        definition.schema,
        mergedParamsSchema,
      );

      if (!requestValidation.ok) {
        return requestValidation.response;
      }

      (context as unknown as { body: unknown }).body =
        requestValidation.data.body;
      (context as unknown as { query: unknown }).query =
        requestValidation.data.query;
      if (definition.schema?.headers) {
        (context as unknown as { headers: unknown }).headers =
          requestValidation.data.headers;
      } else {
        exposeAllHeaders(context);
      }
      (context as unknown as { params: unknown }).params =
        requestValidation.data.params;
      if (definition.schema?.file) {
        (context as unknown as { file: unknown }).file =
          requestValidation.data.file;
      }
      if (definition.schema?.files) {
        (context as unknown as { files: unknown }).files =
          requestValidation.data.files ?? [];
      }

      const originalJson = context.json.bind(context);

      (context as unknown as { json: typeof context.json }).json = ((
        payload: unknown,
        status?: number,
      ) => {
        const responseStatus = typeof status === "number" ? status : 200;

        if (responseStatus >= 200 && responseStatus <= 299) {
          return originalJson(
            {
              code: "SUCCESS",
              message: getStatusMessage(responseStatus),
              data: payload,
            } as never,
            responseStatus as never,
          );
        }

        return originalJson(payload as never, status as never);
      }) as typeof context.json;

      (context as unknown as { returns: unknown }).returns = ((
        payload: unknown,
      ) => payload) as unknown;

      (context as unknown as { response: unknown }).response = ((response: {
        status: number;
        data: unknown;
        code?: string;
        message?: string;
        issues?: unknown[];
        headers?: Record<string, string>;
      }) =>
        createExplicitRouteResponse({
          ...response,
          issues: response.issues as never,
        })) as unknown;

      const procedureContributions: Record<string, unknown> = {};
      (
        context as unknown as { procedures: Record<string, unknown> }
      ).procedures = procedureContributions;

      for (const { procedure } of runningProcedures) {
        try {
          await runProcedure(context, procedure, procedureContributions);
        } catch (error) {
          return respondToThrown(
            error,
            "procedure",
            context,
            method,
            procedure.throws ? throws : routeThrows,
            reportUndeclared,
          );
        }
      }

      const respondToHandlerError = (error: unknown) =>
        respondToThrown(
          error,
          "handler",
          context,
          method,
          routeThrows,
          reportUndeclared,
        );

      const events = definition.schema?.stream;
      if (events) {
        // Hono answers HEAD with the GET route and drops the body, so nothing
        // would ever read the stream, or end it.
        if (context.req.method === "HEAD") {
          return eventStreamHead();
        }
        const controller = this.streams.open(context.req.raw);
        (context as unknown as { signal: AbortSignal }).signal =
          controller.signal;
        return respondWithEvents({
          handle: () => definition.handle(context as never),
          events,
          controller,
          toErrorResponse: respondToHandlerError,
        });
      }

      let handlerResult: unknown;
      try {
        handlerResult = await definition.handle(context as never);
      } catch (error) {
        return respondToHandlerError(error);
      }

      if (handlerResult instanceof Response) {
        return handlerResult;
      }

      const normalizedResult = normalizeHandlerSuccessResult(handlerResult);
      return originalJson(
        normalizedResult.responseBody as never,
        normalizedResult.status as never,
        normalizedResult.headers as never,
      );
    };

    /** `runPostHookPipeline` inside the plugins' `aroundHooks`. */
    const runWrappedPipeline = async (
      context: Context,
      routeConfig: RouteConfig<TRouteConfigExtensions>,
    ): Promise<Response> => {
      if (sortedAroundHooks.length === 0) {
        return runPostHookPipeline(context);
      }
      const dispatch = async (index: number): Promise<Response> => {
        const hook = sortedAroundHooks[index];
        return hook
          ? hook.run(context, routeConfig, () => dispatch(index + 1))
          : runPostHookPipeline(context);
      };
      try {
        return await dispatch(0);
      } catch (error) {
        return respondToThrown(
          error,
          "hook",
          context,
          method,
          routeThrows,
          reportUndeclared,
        );
      }
    };

    /** What applies under the server's defaults, until `server.config()` replaces them. */
    const settingsUnder = memoizeByObject((defaults: RouteConfig<object>) => {
      const config = mergeRouteConfig(
        defaults as RouteConfig<TRouteConfigExtensions>,
        definition.config as RouteConfig<TRouteConfigExtensions> | undefined,
      );
      return { config, bodyLimit: resolveBodyLimit(config, definition.schema) };
    });

    /**
     * Outer handler: runs sorted `beforeValidationHooks` (plugin-contributed
     * auth hook, route-level hooks, etc.) so plugin extensions like `c.auth`
     * are set before any middleware runs. Then middlewares wrap
     * `runWrappedPipeline` (validation → procedures → handler) with
     * Hono-style `(c, next)` semantics.
     *
     * This ordering matches the static type: `MiddlewareHandlerContext` claims
     * plugin refinements apply, which is only truthful once hooks have run.
     */
    return async (context: Context): Promise<Response> => {
      const { config: effectiveRouteConfig, bodyLimit } = settingsUnder(
        this.defaultRouteConfig,
      );

      for (const hook of sortedHooks) {
        const hookResult = await hook.run(context, effectiveRouteConfig);
        if (hookResult instanceof Response) {
          return hookResult;
        }
      }

      // After the hooks, so a rejected (unauthenticated, rate-limited)
      // request is answered without reading its body at all.
      const tooLarge = await enforceBodyLimit(context, bodyLimit);
      if (tooLarge) {
        return tooLarge;
      }

      // Before the middlewares, since they throw it too.
      (context as unknown as { error: unknown }).error = createDeclaredError;

      if (middlewares.length === 0) {
        return runWrappedPipeline(context, effectiveRouteConfig);
      }

      // Each middleware gets its own `next`, memoized: calling it twice, or
      // awaiting it without returning its response (the Hono habit), still
      // runs the rest of the chain exactly once.
      const dispatch = async (index: number): Promise<Response> => {
        if (index >= middlewares.length) {
          return runWrappedPipeline(context, effectiveRouteConfig);
        }
        const current = middlewares[index]!;
        let downstream: Promise<Response> | undefined;
        const next = (): Promise<Response> => {
          downstream ??= dispatch(index + 1);
          return downstream;
        };

        try {
          const result: unknown = await current.handle(context as never, next);
          if (result instanceof Response) {
            return result;
          }
          // The types refuse a returned `c.error(...)`, but untyped code can
          // still do it, and a guard must not let that request through.
          if (result instanceof ApiError) {
            throw result;
          }
          // A middleware that returned nothing passes on what `next()` gave it,
          // or, if it never called `next()`, lets the chain continue once.
          return await next();
        } catch (error) {
          return respondToThrown(
            error,
            "middleware",
            context,
            method,
            current.throws ? throws : routeThrows,
            reportUndeclared,
          );
        }
      };

      return dispatch(0);
    };
  }

  public addFromCurrentFile<
    TSchema extends RouteSchema,
    TParamsSchema extends RouteParamsSchema | undefined = undefined,
    TContextExtensions extends object = {},
    TRouteConfigExtensions extends object = {},
  >(
    definition: RouteDefinition<
      TSchema,
      TParamsSchema,
      TContextExtensions,
      TRouteConfigExtensions
    >,
  ): string {
    const routeFilePath = this.resolveRegisteringFile(
      this.currentRouteFilePath,
    );
    if (!routeFilePath) {
      throw new Error(
        "server.route() can only be called while route files are being loaded.",
      );
    }

    return this.add(routeFilePath, definition);
  }

  /**
   * The discovered file that is registering a route or middleware right now:
   * the innermost one on the call stack, or else the file discovery is
   * importing. They differ when one route file imports another: the imported
   * file's top level runs while its importer is still the one being loaded,
   * and its routes must still get its own path.
   */
  private resolveRegisteringFile(fallback: string | null): string | null {
    if (fallback === null) {
      return null;
    }
    for (const filePath of callStackFilePaths()) {
      if (this.discoveredFilePaths.has(filePath)) {
        return filePath;
      }
    }
    return fallback;
  }

  private isRouteFile(filePath: string): boolean {
    const normalizedFilePath = filePath.replaceAll("\\", "/");
    const fileName = normalizedFilePath.split("/").at(-1);
    const extension = fileName ? extname(fileName) : "";
    const isSupportedSourceFile = SUPPORTED_EXTENSIONS.has(
      extension as SupportedExtension,
    );

    if (!isSupportedSourceFile) {
      return false;
    }

    const pathSegments = normalizedFilePath
      .split("/")
      .filter((segment) => segment.length > 0);

    if (this.basePathSegments.length === 0) {
      return true;
    }

    for (
      let index = 0;
      index <= pathSegments.length - this.basePathSegments.length;
      index += 1
    ) {
      const isMatch = this.basePathSegments.every(
        (basePathSegment, offset) =>
          pathSegments[index + offset] === basePathSegment,
      );

      if (isMatch) {
        return true;
      }
    }

    return false;
  }

  private async walkFiles(dirPath: string): Promise<string[]> {
    const dirEntries = await readdir(dirPath, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of dirEntries) {
      const fullPath = join(dirPath, entry.name);

      if (entry.isDirectory()) {
        files.push(...(await this.walkFiles(fullPath)));
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const extension = extname(entry.name) as SupportedExtension;

      if (SUPPORTED_EXTENSIONS.has(extension)) {
        files.push(fullPath);
      }
    }

    return files;
  }
}
