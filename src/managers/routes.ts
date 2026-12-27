/**
 * The route registry of a server: discovery imports the route and middleware
 * files, each file's `server.route()` / `server.middleware()` call lands
 * here, and every route is mounted on Hono with its pipeline
 * (`managers/pipeline.ts`) and recorded for the client manifest.
 */
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hono } from "hono";
import { createRouteSettings } from "../config/routes.js";
import { DEFAULT_BASE_PATH, filePathToUrlPath } from "../parser.js";
import type { RouteDefinition } from "../types/route.js";
import type { RouteConfig } from "../types/config.js";
import type { RouteParamsSchema, RouteSchema } from "../types/schema.js";
import type { AnyMiddlewareDefinition } from "../types/middleware.js";
import { assertStreamSchema, OpenStreams } from "../http/event-stream.js";
import { callStackFilePaths } from "../utils/call-site.js";
import { logInfo } from "../utils/log.js";
import {
  appendClientManifestRoute,
  finalizeClientManifest,
  type ClientManifest,
  type ClientManifestJsonSchema,
  type FinalizeClientManifestOptions,
  type RegisteredManifestRoutes,
} from "../client-manifest.js";
import {
  manifestModels,
  serializeModels,
  type ManifestModels,
} from "../schema/json-schema.js";
import { ModelRegistry } from "../schema/models.js";
import { mergeThrows } from "../schema/throws.js";
import type { ModelDefinition } from "../types/model.js";
import { DirectoryMiddlewares, discoverRouteFiles } from "./discovery.js";
import { activeProcedures, createRouteHandler } from "./pipeline.js";

/**
 * Registers the routes and middlewares of one server, mounts them on its
 * Hono app, and keeps what the client manifest needs. It is `server.routes`:
 * the server drives it, and plugins wrap its `addFromCurrentFile` to add
 * their hooks to each route.
 */
export class RouteManager {
  /** The URL path of every route file registered, by its absolute path. */
  public readonly cache = new Map<string, string>();
  /** The `.describe()` text of every route that has one, by `METHOD /path`. */
  public readonly routeDescriptions = new Map<string, string>();
  /** The event streams under way; the server ends them when it closes. */
  public readonly streams = new OpenStreams();

  private readonly clientManifestRoutesByPath: RegisteredManifestRoutes =
    new Map();
  /** The declared models; every route schema is serialized against them. */
  private readonly models = new ModelRegistry();
  /** The models' bodies, serialized on first use once every model is declared. */
  private modelBodies?: Record<string, ClientManifestJsonSchema> | undefined;
  /** The models each side of a route schema may point at, found with the bodies. */
  private manifestModels?: ManifestModels | undefined;
  /** The file discovery is importing now, while it imports one. */
  private currentRouteFilePath: string | null = null;
  private currentMiddlewareFilePath: string | null = null;
  /** Every route and middleware file discovery imports, as absolute paths. */
  private readonly discoveredFilePaths = new Set<string>();
  private defaultRouteConfig: RouteConfig<object> = {};
  /** Middlewares registered during file-system discovery, by directory. */
  private readonly middlewares = new DirectoryMiddlewares();

  /**
   * @param rootDirPath The directory discovery walks; route paths are
   *   relative to it.
   * @param basePath The segments under which route files live (`routes`).
   */
  public constructor(
    private readonly app: Hono,
    private readonly rootDirPath: string,
    private readonly basePath: string = DEFAULT_BASE_PATH,
    options: { defaultRouteConfig?: RouteConfig<object> } = {},
  ) {
    this.defaultRouteConfig = options.defaultRouteConfig ?? {};
  }

  /**
   * Replaces the server's default route config. Routes already registered
   * pick it up on their next request.
   */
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

  /**
   * Imports every route and middleware file under the root directory, so
   * their `server.route()` and `server.middleware()` calls register. Every
   * middleware file comes first, so a route finds the middlewares above it.
   *
   * @returns The URL paths of the routes registered.
   */
  public async registerDiscovered(): Promise<string[]> {
    const files = await discoverRouteFiles(
      resolve(this.rootDirPath),
      this.basePath,
    );

    this.cache.clear();
    this.clientManifestRoutesByPath.clear();
    this.middlewares.clear();
    this.discoveredFilePaths.clear();
    for (const filePath of files.all) {
      this.discoveredFilePaths.add(filePath);
    }

    try {
      for (const middlewareFilePath of files.middlewareFiles) {
        this.currentMiddlewareFilePath = middlewareFilePath;
        await import(pathToFileURL(middlewareFilePath).href);
      }
      this.currentMiddlewareFilePath = null;

      for (const routeFilePath of files.routeFiles) {
        this.currentRouteFilePath = routeFilePath;
        await import(pathToFileURL(routeFilePath).href);
      }
    } finally {
      this.currentMiddlewareFilePath = null;
      this.currentRouteFilePath = null;
    }

    return [...this.cache.values()];
  }

  /**
   * Called by the middleware builder while discovery imports a middleware
   * file: binds the definition to that file's directory.
   *
   * @throws outside discovery: a middleware applies by where its file is.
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

    this.middlewares.add(middlewareFilePath, {
      ...definition,
      sourceFilePath: middlewareFilePath,
    });

    logInfo(
      `Registered middleware from ${relative(this.rootDirPath, middlewareFilePath)}${
        definition.description ? ` (${definition.description})` : ""
      }`,
    );
  }

  /**
   * Mounts a route on the app, with its pipeline, and records it for the
   * client manifest.
   *
   * @param filePath The route file, absolute; its path under the root and
   *   base path becomes the URL path.
   * @returns The URL path, like `/users/:id`.
   */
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
    const method = definition.method.toUpperCase();
    const route = `${method} ${routePath}`;
    assertStreamSchema(definition.schema, route);

    const middlewares = this.middlewares.forRouteFile(
      filePath,
      this.rootDirPath,
    );
    const throws = mergeThrows(
      [
        ...middlewares.map((middleware) => middleware.throws),
        ...activeProcedures(definition).map(
          (applied) => applied.procedure.throws,
        ),
        definition.schema?.throws,
      ],
      route,
      this.getManifestModels(),
    );
    const settings = createRouteSettings(definition.config, definition.schema);
    const handler = createRouteHandler({
      definition,
      route,
      throws,
      middlewares,
      settings: () => settings(this.defaultRouteConfig),
      streams: this.streams,
    });

    if (definition.method === "any") {
      this.app.all(routePath, handler);
    } else {
      this.app.on(method, routePath, handler);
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
      settings,
      definition: throws
        ? { ...definition, schema: { ...definition.schema, throws } }
        : definition,
      models: this.getManifestModels(),
    });

    logInfo(`Registered ${route}`);

    return routePath;
  }

  /**
   * Called by the route builder's `.handle()` while discovery imports a
   * route file: {@link add} for that file.
   *
   * @throws outside discovery: a route's path comes from its file.
   */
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
}
