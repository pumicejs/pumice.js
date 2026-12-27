import type { Server as HttpServer, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { RouteManager } from "../managers/routes.js";
import { DEFAULT_BASE_PATH } from "../parser.js";
import {
  createRouteBuilder,
  type RouteBuilderMethodSelectionStage,
} from "../builders/route.js";
import {
  createProcedureBuilder,
  type ProcedureBuilderStage,
} from "../builders/procedure.js";
import {
  createMiddlewareBuilder,
  type MiddlewareBuilderStage,
} from "../builders/middleware.js";
import { mergeRouteConfig } from "../config/routes.js";
import type { RouteConfig } from "../types/config.js";
import { getStatusMessage } from "../errors/api.js";
import type {
  ServerConstructOptions,
  ServerConfig,
  ServerListenOptions,
} from "../types/server.js";
import type { ContextRefinementRule, ServerPlugin } from "../types/plugin.js";
import { assertUniquePluginRegistration } from "../plugin-registration.js";
import type { Simplify } from "../utils/types.js";
import type { ClientManifest } from "../client-manifest.js";
import type {
  CheckedModelDefinitions,
  ModelDefinition,
} from "../types/model.js";
import { createApiJsonErrorResponse } from "../http/json-envelope.js";
import { requestIdLogSuffix } from "../http/request-id.js";
import { describeThrown, logError, logInfo } from "../utils/log.js";
import type { DeepMergeObjects } from "../utils/types.js";

/**
 * Top-level pumice.js HTTP server.
 *
 * Owns the underlying Hono app, the file-system route discovery pipeline,
 * and the plugin registry. Construct directly with `new Server(options)`
 * for ad-hoc setups, or use {@link ServerBuilder} for a fluent setup that
 * collects plugins/config before instantiation.
 *
 * Lifecycle:
 * 1. Configure defaults via {@link Server.config} and register plugins via {@link Server.use}.
 * 2. Call {@link Server.listen} to apply plugins, walk the route tree under
 *    `<rootDir>/<basePath>`, import every `route.{ts,js,...}` / `*.mw.ts` file,
 *    and bind the HTTP listener.
 * 3. Call {@link Server.close} to stop it, letting the requests under way finish.
 *
 * Inside route files, callers reach back to the same instance to declare
 * routes, procedures, and middlewares:
 * - {@link Server.route} — declarative route builder (`.get()`, `.post()`, etc.)
 * - {@link Server.procedure} — reusable per-request logic that contributes to `c.procedures`
 * - {@link Server.middleware} — directory-scoped pre-route handler (only callable from `middleware.ts` / `*.mw.ts`)
 *
 * @typeParam TContextExtensions Extra fields plugins inject onto the route/middleware/procedure context (e.g. `c.auth`, `c.ratelimiting`).
 * @typeParam TRouteConfigExtensions Extra keys plugins add to per-route config (e.g. `authentication`, `ratelimit`, `exposeClient`).
 * @typeParam TContextRefinementRules Conditional context refinements applied when a route's effective config matches a plugin's `when` predicate.
 * @typeParam TDefaultRouteConfig Server-wide default route config narrowed by {@link Server.config}; drives type-level refinements (e.g. making `c.auth.data` non-optional when `authentication.required: true` is the default).
 *
 * @example
 * ```ts
 * import { Server, AuthenticationPlugin, RatelimitPlugin } from "pumice.js";
 *
 * const server = new Server({ basePath: "routes" })
 *   .use(AuthenticationPlugin({ field: "auth", authenticator }))
 *   .use(RatelimitPlugin())
 *   .config({ routes: { authentication: { required: true } } });
 *
 * await server.listen({ port: 3000 });
 * ```
 */
export class Server<
  TContextExtensions extends object = {},
  TRouteConfigExtensions extends object = {},
  TContextRefinementRules extends ContextRefinementRule = never,
  TDefaultRouteConfig extends object = {},
> {
  private readonly app = new Hono();
  public readonly routes: RouteManager;
  private readonly plugins: ServerPlugin[] = [];
  private configState: ServerConfig<TRouteConfigExtensions>;
  /** ISO-8601 of the moment {@link Server.listen} bound the port. */
  private clientManifestListeningSince?: string;
  private loading?: Promise<string[]>;
  /** The HTTP listener from {@link Server.listen}, until {@link Server.close} has stopped it. */
  private listener?: HttpServer | undefined;
  /** Set while {@link Server.close} runs; every caller gets the same promise. */
  private closing?: Promise<void> | undefined;
  /** The answers under way on the listener, for {@link Server.close}. */
  private readonly answering = new Set<ServerResponse>();

  /**
   * Creates a new server.
   *
   * @param options.basePath Subdirectory under `rootDir` that contains routes/middlewares. Defaults to `"routes"`.
   * @param options.rootDir Absolute (or `cwd`-relative) source root. Defaults to `<cwd>/src`.
   * @param options.config Server-wide defaults — currently `{ routes }` for default per-route config.
   * @param options.models Models for the manifests, as with {@link Server.models}.
   *
   * The route pipeline is wired immediately, but no files are loaded and no
   * port is bound until {@link Server.listen} is called.
   */
  public constructor(
    options: ServerConstructOptions<TRouteConfigExtensions> = {},
  ) {
    const basePath = options.basePath ?? DEFAULT_BASE_PATH;
    const rootDir = options.rootDir ?? resolve(process.cwd(), "src");
    this.configState = options.config ?? {};
    this.app.notFound(() =>
      createApiJsonErrorResponse(404, {
        code: "NOT_FOUND",
        message: getStatusMessage(404),
      }),
    );
    // Routes answer their own errors (`managers/pipeline.ts`); this is for
    // what a plugin mounts on the app, so nothing leaves without the envelope.
    this.app.onError((error, context) => {
      if (error instanceof HTTPException) {
        return error.getResponse();
      }
      logError(
        `[UnhandledError] ${context.req.method} ${context.req.path} -> 500 INTERNAL_ERROR${requestIdLogSuffix(context)}`,
        describeThrown(error),
      );
      return createApiJsonErrorResponse(500, {
        code: "INTERNAL_ERROR",
        message: getStatusMessage(500),
      });
    });
    this.routes = new RouteManager(this.app, rootDir, basePath, {
      defaultRouteConfig: this.configState.routes,
    });
    if (options.models) {
      this.models(options.models);
    }
  }

  /**
   * Boots the HTTP server.
   *
   * Performs three steps in order:
   * 1. Applies every registered plugin, once however often it's called.
   * 2. Walks `<rootDir>/<basePath>` and imports each route / middleware file.
   *    During import, calls to `server.middleware()` / `server.route()` register
   *    handlers against the file currently being loaded.
   * 3. Binds the port, and resolves once it's bound.
   *
   * Resolves to the bound address (its `port` is the one the system picked
   * when `port` is `0`). Rejects when the port can't be bound (`EADDRINUSE`,
   * `EACCES`), and when the server is already listening: one server has one
   * listener, which {@link Server.close} stops.
   *
   * @param options.port HTTP port to bind. Defaults to `3000`.
   * @param options.hostname Address to bind. Defaults to every address.
   *
   * @example
   * `await server.listen({ port: 8080 });`
   */
  public async listen(options: ServerListenOptions = {}): Promise<AddressInfo> {
    if (this.listener) {
      throw new Error(
        "Server.listen: the server is already listening; call close() first",
      );
    }
    const port = options.port ?? 3000;
    // Without a `createServer` option it's node:http's server, never HTTP/2.
    const listener = createAdaptorServer({
      fetch: this.app.fetch,
      ...(options.hostname !== undefined && { hostname: options.hostname }),
    }) as HttpServer;
    // Taken before the first await, so a second listen() in the same tick is refused too.
    this.listener = listener;

    try {
      await this.load();
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(port, options.hostname, () => {
          listener.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      this.listener = undefined;
      throw error;
    }

    this.trackAnswers(listener);
    this.clientManifestListeningSince = new Date().toISOString();
    // Bound to a port, not a pipe, so the address is never a string or null.
    const address = listener.address() as AddressInfo;
    logInfo(
      `Server listening at http://${options.hostname ?? "localhost"}:${address.port}`,
    );
    return address;
  }

  /**
   * Stops the HTTP listener, for a graceful shutdown.
   *
   * New connections are refused at once and idle keep-alive connections are
   * closed. Requests under way finish and get their answers, each with
   * `Connection: close`, and the promise resolves when the last connection has
   * ended. It waits as long as they take: race it against your own deadline if
   * the process has one. Only event streams (`.stream(...)`) are cut off, since
   * they could go on for ever: their `c.signal` aborts, and clients see a stream
   * without its end. Resolves at once when the server isn't listening;
   * calling it again while it closes returns the same promise. `listen()` may
   * bind again afterwards.
   *
   * @example
   * ```ts
   * process.once("SIGTERM", async () => {
   *   await server.close();
   *   process.exit(0);
   * });
   * ```
   */
  public close(): Promise<void> {
    const listener = this.listener;
    if (!listener) {
      return Promise.resolve();
    }
    this.closing ??= new Promise<void>((resolve, reject) => {
      // Refuses new connections and ends the idle ones.
      listener.close((error) => (error ? reject(error) : resolve()));
      for (const response of this.answering) {
        endsConnection(response);
      }
      this.routes.streams.close();
    }).finally(() => {
      this.routes.streams.reopen();
      this.listener = undefined;
      this.closing = undefined;
    });
    return this.closing;
  }

  /**
   * Lets {@link Server.close} end keep-alive connections as their answers go
   * out. Node's `close()` ends only the connections idle at that moment, and
   * keeps one whose answer was still under way open for its keep-alive
   * timeout, so the close would wait seconds more for nothing.
   */
  private trackAnswers(listener: HttpServer): void {
    // First in line, so the header is set before the app's handler can answer.
    listener.prependListener("request", (_request, response) => {
      if (this.closing) {
        endsConnection(response);
      }
      this.answering.add(response);
      response.once("close", () => {
        this.answering.delete(response);
        if (this.closing) {
          // The connection counts as idle only once the answer's `close` has run.
          setImmediate(() => listener.closeIdleConnections());
        }
      });
    });
  }

  /**
   * Applies the plugins and discovers the route tree, without binding a port.
   *
   * {@link Server.listen} calls it first; call it yourself to use the server
   * in-process (tests, other runtimes) through {@link Server.fetch}. Safe to
   * call any number of times: the work happens once, and every call resolves
   * to the URL paths that were registered.
   *
   * @example
   * ```ts
   * await server.load();
   * const res = await server.fetch(new Request("http://test/users/1"));
   * ```
   */
  public load(): Promise<string[]> {
    this.loading ??= (async () => {
      await this.applyPlugins();
      const loadedRoutes = await this.routes.registerDiscovered();
      logInfo("Routes loaded:", loadedRoutes);
      return loadedRoutes;
    })();
    return this.loading;
  }

  /**
   * Answers one request in-process, exactly as the HTTP listener would.
   *
   * Loads the server first if {@link Server.load} hasn't run yet. `env` is
   * passed through to Hono as its bindings; on Node, `listen()` passes the
   * `incoming` / `outgoing` pair there, which is where the client's socket
   * address comes from (see the `trustProxy` options of the rate-limit and
   * logger plugins).
   */
  public async fetch(request: Request, env?: unknown): Promise<Response> {
    await this.load();
    return this.app.fetch(request, env);
  }

  /**
   * Opens a fluent route-definition chain bound to the current source file.
   *
   * Must be called from inside a route file (e.g. `src/routes/users/[id]/route.ts`)
   * during route discovery — the URL path is derived from the file's location
   * relative to `<rootDir>/<basePath>`. Calling outside of discovery throws.
   *
   * Chain order (each step returns the next stage):
   *
   * ```text
   * server.route()
   *   ├── .params(zodObject)         // path params shared by every method declared here
   *   ├── .config(partialRouteConfig)// route-level defaults (auth, ratelimit, etc.)
   *   ├── .procedure(factory, opts?) // attach reusable per-request logic
   *   └── .<method>()                // any | get | post | put | patch | delete | options
   *         ├── .describe(string)    // human-readable summary surfaced in the manifest
   *         ├── .config(...)         // per-method config (deep-merged over route-level)
   *         ├── .schema({...})       // body / query / headers / response / throws / file(s)
   *         ├── .body(...) / .query(...) / .headers(...)
   *         ├── .response(...) / .throws(...)
   *         ├── .stream({...})       // server-sent events, in place of .response(...)
   *         ├── .file(...) / .files(...) // multipart upload contracts (non-GET only)
   *         └── .handle((c) => ...)  // finalize and register
   * ```
   *
   * The handler context (`c`) is fully typed: `c.body`, `c.query`, `c.headers`,
   * `c.params`, `c.file` / `c.files`, `c.procedures`, plus `c.json` / `c.response` /
   * `c.error` / `c.returns` constrained by the declared schemas, plus any plugin
   * extensions (e.g. `c.auth`, `c.ratelimiting`).
   *
   * After `.handle(...)`, the same builder can declare additional methods on
   * the same path (e.g. add a `.post()` after a `.get()`).
   *
   * @example
   * ```ts
   * // src/routes/users/[id]/route.ts
   * server.route()
   *   .params(z.object({ id: z.coerce.number() }))
   *   .get()
   *     .describe("Get user")
   *     .schema({ response: { 200: UserSchema } })
   *     .handle(async (c) => ({ user: await users.find(c.params.id) }))
   *   .delete()
   *     .describe("Delete user")
   *     .config({ authentication: { required: true } })
   *     .handle(async (c) => { await users.remove(c.params.id); return c.response({ status: 204, data: undefined }); });
   * ```
   */
  public route(): RouteBuilderMethodSelectionStage<
    undefined,
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  > {
    return createRouteBuilder<
      TContextExtensions,
      TRouteConfigExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig
    >((definition) => this.routes.addFromCurrentFile(definition));
  }

  /**
   * Starts the definition of a reusable per-request procedure.
   *
   * Procedures encapsulate work that's shared across multiple routes —
   * loading a resource by id, checking ownership, validating extra params,
   * gating on a feature flag — and surface their result on `c.procedures`
   * to every route that attaches them.
   *
   * Chain order:
   *
   * ```text
   * server.procedure()
   *   ├── .config<TConfig>()        // type-only: declares the config shape callers must pass
   *   ├── .params(zodObject)        // params merged with the route's params (route wins on collision)
   *   ├── .throws({...})            // 4xx errors it throws, added to every route it runs on
   *   └── .handle(async (c) => ...) // returns a factory; call it with config to apply on a route
   * ```
   *
   * The returned factory is what you actually attach via
   * `route().procedure(myProc({ ...config }), { applyOnMethods?: [...] })`.
   * The handler's return value (an object) becomes a property on `c.procedures`
   * — typed precisely from the inferred return type.
   *
   * Procedures run after request validation and before the route handler, in
   * the order they were attached.
   *
   * @example
   * ```ts
   * // src/procedures/user.ts
   * export const userProcedure = server.procedure()
   *   .config<{ skipOwnershipCheck?: boolean }>()
   *   .params(z.object({ userId: z.coerce.number() }))
   *   .throws({ 404: z.void(), 403: { NOT_OWNER: z.void() } })
   *   .handle(async (c) => {
   *     const user = await repos.users.findUnique({ where: { id: c.params.userId } });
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
   *   .get().handle((c) => ({ user: c.procedures.user })); // typed: User, not User | undefined
   * ```
   */
  public procedure(): ProcedureBuilderStage<
    {},
    undefined,
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  > {
    return createProcedureBuilder<
      TContextExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig
    >();
  }

  /**
   * Declares a middleware scoped to the directory of the file that calls it.
   *
   * **Where it can be called**: only from inside a `middleware.ts` or any
   * `*.mw.ts` file during route discovery. Calling it elsewhere throws.
   *
   * **What it applies to**: every route registered in the same directory or
   * any nested directory. Routing groups like `(auth-stuff)` count as
   * directories for scoping even though they're stripped from the URL path —
   * put a middleware inside a group to limit it to routes in that group.
   *
   * **Execution order**: outermost-first → innermost-last (root middleware
   * runs first, the deepest one wraps the route handler). Within a single
   * directory, middlewares run in registration order.
   *
   * **Hono-style flow**: receive `(c, next)`. Call `next()` to continue down
   * the chain; throw `c.error({...})` or return a `Response` (or resolve to
   * one) to short-circuit. The resolved value of `next()` is the final
   * `Response` from the route.
   *
   * **Errors**: what `.throws({...})` declares joins the contract of every
   * route the middleware runs for, so the manifests and generated clients
   * know it.
   *
   * @example
   * ```ts
   * // src/routes/(staff)/middleware.ts — applies to every route under the (staff) group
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
  public middleware(): MiddlewareBuilderStage<
    TContextExtensions,
    TContextRefinementRules,
    TDefaultRouteConfig
  > {
    return createMiddlewareBuilder<
      TContextExtensions,
      TContextRefinementRules,
      TDefaultRouteConfig
    >((definition) => this.routes.addMiddlewareFromCurrentFile(definition));
  }

  /**
   * Returns a JSON-serializable manifest describing every registered route.
   *
   * Includes path, source file, params schema (as JSON Schema), per-method
   * descriptors / schemas / merged config, and framework metadata. Used by
   * the {@link ClientGenerationPlugin} to expose `GET /@client` for codegen,
   * and by tooling that wants to introspect the running app.
   *
   * Routes whose effective config has `exposeClient: false` are still present
   * here — filtering happens in the plugin.
   */
  public getClientManifest(): ClientManifest {
    return this.routes.getClientManifest(
      this.clientManifestListeningSince !== undefined
        ? { listeningSince: this.clientManifestListeningSince }
        : undefined,
    );
  }

  /**
   * Declares models: named schemas that `/@client` and `/@docs` describe once,
   * under their top-level `models`, and that route schemas point at.
   *
   * Routes don't change. Wherever a route schema uses a declared schema (or a
   * `.describe()`, `.meta()`, `.refine()` or `.brand()` of it), the manifests
   * say `{ "$ref": "#/models/<name>" }`; an object that adds properties to a
   * model (`Image.extend({ shareUrl })`) is `allOf` of that ref and the extra
   * properties. Anything else stays written out in full. Appends to earlier
   * calls; see `docs/concepts/models.md`.
   *
   * Throws when a name isn't PascalCase or is taken, when a schema is declared
   * twice or has the same properties as another model, when a model is
   * `z.void()`, and when a route has already registered: route schemas are
   * serialized as routes register, so declare models first.
   *
   * @example
   * ```ts
   * server.models([
   *   { name: "User", schema: UserSchema, description: "Someone with an account." },
   *   { name: "Board", schema: BoardSchema },
   * ]);
   * ```
   */
  public models<const TDefinitions extends readonly ModelDefinition[]>(
    definitions: CheckedModelDefinitions<TDefinitions>,
  ): this {
    this.routes.declareModels(definitions, "Server.models");
    return this;
  }

  /**
   * Sets server-wide defaults, currently `{ routes }` for default per-route config.
   *
   * Deep-merges with any previous call so you can layer plugin-contributed
   * keys (e.g. `{ authentication: { required: true } }`) on top of base
   * defaults. Method-level / route-level config overrides anything set here.
   *
   * Type-level: tightens `TDefaultRouteConfig` so plugin context refinements
   * (e.g. `c.auth.data` becoming non-optional when `authentication.required`
   * is true by default) propagate to every route handler.
   *
   * @example
   * ```ts
   * server.config({
   *   routes: {
   *     authentication: { required: true },
   *     ratelimit: { limit: 100, timeframe: 60_000 },
   *   },
   * });
   * ```
   */
  public config<TNextConfig extends RouteConfig<TRouteConfigExtensions>>(
    config: ServerConfig<TRouteConfigExtensions> & { routes?: TNextConfig },
  ): Server<
    TContextExtensions,
    TRouteConfigExtensions,
    TContextRefinementRules,
    DeepMergeObjects<TDefaultRouteConfig, TNextConfig>
  > {
    this.configState = {
      routes: mergeRouteConfig(this.configState.routes, config.routes),
    };
    this.routes.setDefaultRouteConfig(this.configState.routes);
    // The same server; only its type learns the new defaults.
    return this as unknown as Server<
      TContextExtensions,
      TRouteConfigExtensions,
      TContextRefinementRules,
      DeepMergeObjects<TDefaultRouteConfig, TNextConfig>
    >;
  }

  /**
   * Registers a server plugin.
   *
   * Plugins extend the framework with cross-cutting features: authentication,
   * rate limiting, CORS, logging, client manifest generation, etc. Each plugin
   * can:
   *
   * - Add fields to the request context (e.g. `c.auth`, `c.ratelimiting`).
   * - Add keys to per-route config (e.g. `authentication`, `ratelimit`, `exposeClient`).
   * - Mount HTTP routes on the underlying Hono app.
   * - Hook into the route pipeline via `beforeValidationHooks`.
   * - Refine context types when the route's effective config matches a `when` predicate.
   *
   * Plugins are applied once, in registration order, when the server loads
   * ({@link Server.load}, which {@link Server.listen} calls). Plugins marked
   * `unique: true` throw if registered twice with the same `id`.
   *
   * @throws once the server has started loading: a plugin registered then
   *   would never be applied.
   *
   * @example
   * ```ts
   * server
   *   .use(new CorsPlugin({ origin: "https://example.com" }))
   *   .use(AuthenticationPlugin({ field: "auth", authenticator }))
   *   .use(RatelimitPlugin())
   *   .use(new LoggerPlugin())
   *   .use(ClientGenerationPlugin());
   * ```
   */
  public use<
    TPluginContextExtensions extends object,
    TPluginRouteConfigExtensions extends object,
    TPluginContextRefinementRules extends ContextRefinementRule,
  >(
    plugin: ServerPlugin<
      TPluginContextExtensions,
      TPluginRouteConfigExtensions,
      TPluginContextRefinementRules
    >,
  ): Server<
    Simplify<TContextExtensions & TPluginContextExtensions>,
    Simplify<TRouteConfigExtensions & TPluginRouteConfigExtensions>,
    TContextRefinementRules | TPluginContextRefinementRules,
    TDefaultRouteConfig
  > {
    if (this.loading) {
      throw new Error(
        "Server.use: register plugins before load() or listen(); this one would never be applied.",
      );
    }
    assertUniquePluginRegistration(this.plugins, plugin, "Server.use");
    this.plugins.push(plugin);
    // The same server; only its type learns what the plugin adds.
    return this as unknown as Server<
      Simplify<TContextExtensions & TPluginContextExtensions>,
      Simplify<TRouteConfigExtensions & TPluginRouteConfigExtensions>,
      TContextRefinementRules | TPluginContextRefinementRules,
      TDefaultRouteConfig
    >;
  }

  /** Applies every plugin, in registration order; {@link Server.load} runs it once. */
  private async applyPlugins(): Promise<void> {
    for (const plugin of this.plugins) {
      await plugin.apply({
        // A plugin sees the server without this one's type parameters.
        server: this as unknown as Server<object, object, never>,
        app: this.app,
      });
    }
  }
}

/**
 * Marks an answer as the last on its connection (`Connection: close`), when
 * its headers haven't gone out yet: the client then doesn't send its next
 * request down a connection the server is about to end.
 */
function endsConnection(response: ServerResponse): void {
  if (!response.headersSent) {
    response.setHeader("connection", "close");
  }
}
