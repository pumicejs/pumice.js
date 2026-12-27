import type { Context } from "hono";
import type { ServerPlugin } from "../types/plugin.js";
import type {
  DocsGroupDefinition,
  DocsManifestAccess,
  DocsRouteConfigExtension,
  DocsTagDefinition,
  DocsUnknownReferenceStrategy,
} from "../types/docs.js";
import { buildDocsManifest } from "./docs-manifest.js";
import { serveManifest } from "./manifest-endpoint.js";
import { logWarn } from "../utils/log.js";

/**
 * Options for {@link DocsPlugin}.
 */
export type DocsPluginOptions = {
  /**
   * Tag registry. Routes reference these by `name` via
   * `route.config({ docs: { tags: ["name", ...] } })`.
   *
   * Unknown tags are dropped from the manifest and, by default, reported
   * with a `console.warn` (see {@link onUnknownTag}).
   */
  tags?: DocsTagDefinition[];
  /**
   * Group registry. Each group can claim routes via {@link DocsGroupDefinition.match},
   * be referenced explicitly via `route.config({ docs: { group: "Name" } })`,
   * or both.
   *
   * Routes that don't match any registered group are grouped by the first
   * URL path segment, or go to {@link defaultGroup} if even that yields
   * nothing.
   */
  groups?: DocsGroupDefinition[];
  /**
   * Group used when neither a per-route override, a registry match, nor the
   * auto-segment fallback produces a usable group (e.g. for the root path).
   *
   * Omit to leave such routes ungrouped at the manifest root.
   */
  defaultGroup?: { name: string; label?: string };
  /**
   * HTTP path the docs manifest is served at.
   *
   * Defaults to `"/@docs"` (the leading `@` keeps it out of the way of
   * normal routes — same convention as `ClientGenerationPlugin`).
   */
  path?: string;
  /**
   * Optional gate invoked for every manifest request before the payload is
   * built. Returning `{ allow: false }` short-circuits with a JSON error
   * envelope (defaults: 403 / `FORBIDDEN`).
   */
  authenticator?: (
    context: Context,
  ) => DocsManifestAccess | Promise<DocsManifestAccess>;
  /**
   * What to do when a route references a tag that isn't in {@link tags}.
   *
   * References are checked as the manifest is built, on a request to it.
   * Defaults to `"warn"`: a `console.warn`, once per unknown reference, and
   * the tag is dropped from the route's list. `"throw"` fails that request
   * with a 500; `"ignore"` only drops the tag.
   */
  onUnknownTag?: DocsUnknownReferenceStrategy;
  /**
   * What to do when a route references a group name (via `docs.group`)
   * that isn't in {@link groups}, or a group's `parent` is unknown or makes
   * it its own ancestor.
   *
   * Checked and reported like {@link onUnknownTag}. A group with such a
   * parent is placed at the top level. A route whose `docs.group` is unknown
   * is left out of the manifest, a known bug (docs/development/roadmap.md,
   * "The docs plugin drops routes whose docs.group isn't declared").
   */
  onUnknownGroup?: DocsUnknownReferenceStrategy;
};

/**
 * Exposes a docs manifest describing the running app — tags, groups, routes —
 * as a JSON endpoint suitable for any external docs UI.
 *
 * What it adds:
 * - **Route-config key**: `docs?: { tags?, group?, summary?, description?, deprecated?, hidden?, order?, examples? }`
 *   typed via the plugin's `TRouteConfigExtensions`.
 * - **HTTP route**: `GET <path>` (default `/@docs`) returning the
 *   {@link DocsManifest} (tag registry, the declared models the documented
 *   routes use, and a sorted, nested group tree of routes).
 * - **Checks**: references from `docs.tags` / `docs.group` / `parent` are
 *   checked against the registry as the manifest is built. The default is
 *   `warn` (drop + one `console.warn` each); configurable per kind to
 *   `throw` or `ignore`.
 *
 * Grouping precedence (highest wins):
 * 1. Per-route `docs.group` override
 * 2. First registered group whose `match` matches the route
 * 3. Auto-grouping by first URL path segment
 * 4. Plugin-level `defaultGroup`
 *
 * Marked `unique: true` (id: `"pumice.js/docs"`) — registering twice throws.
 *
 * @example
 * ```ts
 * server.use(
 *   DocsPlugin({
 *     tags: [
 *       { name: "auth", label: "Authentication", color: "#22c55e" },
 *       { name: "billing", label: "Billing", color: "#f59e0b" },
 *     ],
 *     groups: [
 *       { name: "API", label: "Public API" },
 *       { name: "Auth", parent: "API", match: { pathPrefix: "/auth" } },
 *       { name: "Billing", parent: "API", match: { pathPrefix: ["/billing", "/checkout"] } },
 *     ],
 *   }),
 * );
 *
 * server.route()
 *   .config({ docs: { tags: ["auth"], summary: "Sign in" } })
 *   .post()
 *     .schema({ body: LoginBody, response: { 200: LoginResponse } })
 *     .handle(async (c) => ...);
 * ```
 */
export function DocsPlugin(
  options: DocsPluginOptions = {},
): ServerPlugin<{}, DocsRouteConfigExtension, never> {
  // The manifest is built per request; each problem is worth one warning.
  const warned = new Set<string>();
  const reportUnknown = (kind: "tag" | "group", message: string): void => {
    const strategy =
      (kind === "tag" ? options.onUnknownTag : options.onUnknownGroup) ??
      "warn";
    if (strategy === "throw") {
      throw new Error(message);
    }
    if (strategy === "warn" && !warned.has(message)) {
      warned.add(message);
      logWarn(`[DocsPlugin] ${message}`);
    }
  };

  return {
    id: "pumice.js/docs",
    unique: true,
    apply({ server, app }) {
      serveManifest(app, {
        path: options.path ?? "/@docs",
        authenticator: options.authenticator,
        deniedMessage: "You are not allowed to access the docs manifest.",
        build: () =>
          buildDocsManifest(server.getClientManifest(), {
            ...options,
            reportUnknown,
          }),
      });
    },
  };
}
