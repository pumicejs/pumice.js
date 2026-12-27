import type { ServerPlugin } from "../types/plugin.js";
import type { RouteMethod } from "../types/route.js";
import {
  CLIENT_MANIFEST_METHOD_ORDER,
  referencedModels,
  type ClientManifest,
  type ClientManifestMethod,
  type ClientManifestRoute,
} from "../client-manifest.js";
import type { ClientGenerationRouteConfigExtension } from "../types/client-generation.js";
import {
  serveManifest,
  type ManifestAuthenticator,
} from "./manifest-endpoint.js";

/**
 * Options for {@link ClientGenerationPlugin}.
 */
export type ClientGenerationPluginOptions = {
  /**
   * Manifest HTTP path.
   *
   * The plugin registers a single `GET <path>` handler. Defaults to `"/@client"`
   * (the leading `@` keeps it out of the way of normal routes).
   */
  path?: string;
  /**
   * Optional gate invoked for every manifest request before the payload is built.
   *
   * Use for API keys, internal tokens, or allowlists for codegen tools.
   * Returning `{ allow: false }` short-circuits with a JSON error envelope
   * (defaults: 403 / `FORBIDDEN`). Returning `{ allow: true }` lets the
   * manifest through unchanged.
   *
   * @example
   * ```ts
   * authenticator: (c) => {
   *   // An unset token must lock the manifest, not open it.
   *   const token = process.env.CLIENT_GEN_TOKEN;
   *   return token && c.req.header("x-internal-token") === token
   *     ? { allow: true }
   *     : { allow: false, status: 401, code: "UNAUTHORIZED", message: "Bad token" };
   * }
   * ```
   */
  authenticator?: ManifestAuthenticator;
};

/** The manifest without `exposeClient: false` methods, and the models only they used. */
function filterManifestByExposeClient(
  manifest: ClientManifest,
): ClientManifest {
  const routes: ClientManifestRoute[] = [];

  for (const route of manifest.routes) {
    const methods: Partial<Record<RouteMethod, ClientManifestMethod>> = {};
    for (const method of CLIENT_MANIFEST_METHOD_ORDER) {
      const entry = route.methods[method];
      if (
        entry !== undefined &&
        entry.effectiveConfig["exposeClient"] !== false
      ) {
        methods[method] = entry;
      }
    }
    if (Object.keys(methods).length > 0) {
      routes.push({ ...route, methods });
    }
  }

  const schemas = routes.flatMap((route) => [
    route.params,
    ...Object.values(route.methods).map((entry) => entry?.schema),
  ]);
  return {
    ...manifest,
    models: referencedModels(manifest.models, schemas),
    routes,
  };
}

/**
 * Exposes the running app's route manifest as a JSON endpoint for client codegen.
 *
 * What it adds:
 * - **HTTP route**: registers `GET <path>` (default `/@client`) returning the
 *   filtered {@link ClientManifest} — every route's path, params, schemas
 *   (Zod → JSON Schema), per-method descriptors / merged config, the declared
 *   models those schemas use, and framework metadata (name, version,
 *   server-listening timestamp).
 * - **Route-config key**: `exposeClient?: boolean`. Set per-route or per-method
 *   to `false` to hide the route from the generated manifest (still served
 *   normally, just not advertised). Defaults to included.
 * - **Optional authenticator**: gate access behind a token / allowlist for
 *   internal-only manifests.
 *
 * Marked `unique: true` (id: `"pumice.js/client-generation"`) — registering
 * twice throws.
 *
 * @example
 * ```ts
 * // expose at the default /@client, no auth (internal network only)
 * server.use(ClientGenerationPlugin());
 *
 * // hide a route from codegen
 * server.route().post().config({ exposeClient: false }).handle(...);
 *
 * // gated manifest; an unset token locks it rather than matching no header
 * server.use(ClientGenerationPlugin({
 *   path: "/__codegen__/manifest",
 *   authenticator: (c) =>
 *     SECRET && c.req.header("x-codegen-token") === SECRET
 *       ? { allow: true }
 *       : { allow: false, status: 401 },
 * }));
 * ```
 */
export function ClientGenerationPlugin(
  options: ClientGenerationPluginOptions = {},
): ServerPlugin<{}, ClientGenerationRouteConfigExtension, never> {
  return {
    id: "pumice.js/client-generation",
    unique: true,
    apply({ server, app }) {
      serveManifest(app, {
        path: options.path ?? "/@client",
        authenticator: options.authenticator,
        deniedMessage: "You are not allowed to access the client manifest.",
        build: () => filterManifestByExposeClient(server.getClientManifest()),
      });
    },
  };
}
