/**
 * Builds the docs manifest (`GET /@docs`) from the client manifest: the tag
 * registry, the group tree with each documented route in it, and the models
 * those routes use. A pure function of its inputs; `DocsPlugin` serves it.
 */
import type { RouteMethod } from "../types/route.js";
import {
  CLIENT_MANIFEST_METHOD_ORDER,
  referencedModels,
  type ClientManifest,
  type ClientManifestMethod,
  type ClientManifestRoute,
} from "../client-manifest.js";
import type {
  DocsGroupDefinition,
  DocsManifest,
  DocsManifestGroup,
  DocsManifestRoute,
  DocsManifestTag,
  DocsRouteMetadata,
  DocsTagDefinition,
} from "../types/docs.js";
import type { DocsPluginOptions } from "./docs.js";

/** The plugin's options that shape the manifest, and where problems go. */
export type DocsManifestOptions = Pick<
  DocsPluginOptions,
  "tags" | "groups" | "defaultGroup"
> & {
  /**
   * Called for each reference that doesn't resolve: an unknown tag, or an
   * unknown or looping group. It may throw, which fails the build.
   */
  reportUnknown: (kind: "tag" | "group", message: string) => void;
};

/** Name prefix of the groups made from a route's first path segment. */
const AUTO_GROUP_PREFIX = "__auto:";

type ResolvedGroup = {
  definition: DocsGroupDefinition;
  /** Declaration index — used as a stable secondary sort key. */
  declaredAt: number;
};

/** The declared groups, and the ones the build adds as routes need them. */
type GroupRegistry = {
  byName: Map<string, ResolvedGroup>;
  /** The declared groups in the order their `match` is tried. */
  matchOrder: ResolvedGroup[];
  /** `match.pathRegex` of each declared group that has one, compiled. */
  pathPatterns: Map<string, RegExp>;
  /** Groups made from first path segments, by name, as routes needed them. */
  auto: Map<string, DocsGroupDefinition>;
  fallback: DocsGroupDefinition | undefined;
};

function asList<TValue>(value: TValue | TValue[] | undefined): TValue[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function matchesGroup(
  group: DocsGroupDefinition,
  pathPattern: RegExp | undefined,
  routePath: string,
  method: RouteMethod,
  tags: string[],
): boolean {
  const { match } = group;
  if (!match) {
    return false;
  }

  const prefixes = asList(match.pathPrefix);
  if (
    prefixes.length > 0 &&
    !prefixes.some(
      (prefix) => routePath === prefix || routePath.startsWith(`${prefix}/`),
    )
  ) {
    return false;
  }

  if (pathPattern && !pathPattern.test(routePath)) {
    return false;
  }

  const methods = asList(match.method);
  if (methods.length > 0 && !methods.includes(method)) {
    return false;
  }

  const requiredTags = asList(match.tag);
  return requiredTags.every((tag) => tags.includes(tag));
}

function docsMetadataOf(
  entry: ClientManifestMethod,
): DocsRouteMetadata | undefined {
  const raw = entry.effectiveConfig["docs"];
  if (raw === undefined || raw === null || typeof raw !== "object") {
    return undefined;
  }
  // `DocsRouteConfigExtension` typed this key where the route set it; the
  // manifest keeps the config as plain JSON.
  return raw as DocsRouteMetadata;
}

function autoGroupOf(routePath: string): DocsGroupDefinition | undefined {
  const firstSegment = routePath.replace(/^\/+/, "").split("/")[0];
  if (!firstSegment) {
    return undefined;
  }
  return { name: `${AUTO_GROUP_PREFIX}${firstSegment}`, label: firstSegment };
}

function resolveTags(
  requested: string[] | undefined,
  registry: Map<string, DocsTagDefinition>,
  routeLabel: string,
  report: DocsManifestOptions["reportUnknown"],
): string[] {
  const resolved: string[] = [];
  for (const name of requested ?? []) {
    if (!registry.has(name)) {
      report("tag", `Route ${routeLabel} references unknown tag "${name}".`);
    } else if (!resolved.includes(name)) {
      resolved.push(name);
    }
  }
  return resolved;
}

/**
 * The group a route goes in, by precedence: its `docs.group`, the first
 * declared group whose `match` claims it, its first path segment, the
 * plugin's `defaultGroup`. `undefined` leaves it ungrouped.
 */
function assignGroup(
  registry: GroupRegistry,
  routePath: string,
  method: RouteMethod,
  tags: string[],
  metadata: DocsRouteMetadata | undefined,
  report: DocsManifestOptions["reportUnknown"],
): DocsGroupDefinition | undefined {
  if (metadata?.group) {
    const explicit = registry.byName.get(metadata.group);
    if (explicit) {
      return explicit.definition;
    }
    // The route is then left out of the tree: docs/development/roadmap.md,
    // "The docs plugin drops routes whose docs.group isn't declared".
    report(
      "group",
      `Route ${method.toUpperCase()} ${routePath} references unknown group "${metadata.group}". It is left out of the docs manifest.`,
    );
    return { name: metadata.group, label: metadata.group };
  }

  for (const candidate of registry.matchOrder) {
    const { definition } = candidate;
    const pattern = registry.pathPatterns.get(definition.name);
    if (matchesGroup(definition, pattern, routePath, method, tags)) {
      return definition;
    }
  }

  const auto = autoGroupOf(routePath);
  if (auto) {
    const existing = registry.auto.get(auto.name);
    if (existing) {
      return existing;
    }
    registry.auto.set(auto.name, auto);
    return auto;
  }

  return registry.fallback;
}

function sortGroupDefinitions(groups: ResolvedGroup[]): ResolvedGroup[] {
  return [...groups].sort((a, b) => {
    const orderA = a.definition.order ?? 0;
    const orderB = b.definition.order ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    if (a.declaredAt !== b.declaredAt) {
      return a.declaredAt - b.declaredAt;
    }
    return a.definition.name.localeCompare(b.definition.name);
  });
}

function sortRoutes(routes: DocsManifestRoute[]): DocsManifestRoute[] {
  return [...routes].sort((a, b) => {
    const orderA = a.order ?? 0;
    const orderB = b.order ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }
    const methodA = CLIENT_MANIFEST_METHOD_ORDER.indexOf(a.method);
    const methodB = CLIENT_MANIFEST_METHOD_ORDER.indexOf(b.method);
    return methodA - methodB;
  });
}

function toManifestTag(tag: DocsTagDefinition): DocsManifestTag {
  return {
    name: tag.name,
    label: tag.label ?? tag.name,
    color: tag.color,
    description: tag.description,
    icon: tag.icon,
  };
}

function emptyManifestGroup(
  definition: DocsGroupDefinition,
): DocsManifestGroup {
  return {
    name: definition.name,
    label: definition.label ?? definition.name,
    description: definition.description,
    icon: definition.icon,
    color: definition.color,
    order: definition.order,
    routes: [],
    children: [],
  };
}

/**
 * The tree of every group that holds a route, itself or below it. A group
 * whose `parent` is unknown, or would make it its own ancestor, is placed at
 * the top: the loop is cut at the group that closes it, in declaration order.
 */
function buildGroupTree(
  declared: DocsGroupDefinition[],
  registry: GroupRegistry,
  routesByGroup: Map<string, DocsManifestRoute[]>,
  report: DocsManifestOptions["reportUnknown"],
): DocsManifestGroup[] {
  const childrenByParent = new Map<string, ResolvedGroup[]>();
  const parentOf = new Map<string, string>();
  const roots: ResolvedGroup[] = [];
  let declaredAt = 0;

  const closesLoop = (name: string, parent: string): boolean => {
    for (
      let ancestor: string | undefined = parent;
      ancestor !== undefined;
      ancestor = parentOf.get(ancestor)
    ) {
      if (ancestor === name) {
        return true;
      }
    }
    return false;
  };

  const place = (definition: DocsGroupDefinition): void => {
    let { parent } = definition;
    if (parent !== undefined && !registry.byName.has(parent)) {
      report(
        "group",
        `Group "${definition.name}" references unknown parent "${parent}". Treating as top-level.`,
      );
      parent = undefined;
    } else if (parent !== undefined && closesLoop(definition.name, parent)) {
      report(
        "group",
        `Group "${definition.name}" would be its own ancestor through its parent "${parent}". Treating as top-level.`,
      );
      parent = undefined;
    }

    const resolved: ResolvedGroup = { definition, declaredAt: declaredAt++ };
    if (parent === undefined) {
      roots.push(resolved);
      return;
    }
    parentOf.set(definition.name, parent);
    const siblings = childrenByParent.get(parent) ?? [];
    siblings.push(resolved);
    childrenByParent.set(parent, siblings);
  };

  const placed = new Set<string>();
  for (const definition of [
    ...declared,
    ...registry.auto.values(),
    ...(registry.fallback ? [registry.fallback] : []),
  ]) {
    if (!placed.has(definition.name)) {
      placed.add(definition.name);
      place(definition);
    }
  }

  const build = ({ definition }: ResolvedGroup): DocsManifestGroup => {
    const node = emptyManifestGroup(definition);
    const routes = routesByGroup.get(definition.name);
    if (routes && routes.length > 0) {
      node.routes = sortRoutes(routes);
    }
    const children = childrenByParent.get(definition.name) ?? [];
    node.children = sortGroupDefinitions(children).map(build);
    return node;
  };

  return sortGroupDefinitions(roots)
    .map(build)
    .filter((node) => node.routes.length > 0 || node.children.length > 0);
}

function collectGroupRoutes(groups: DocsManifestGroup[]): DocsManifestRoute[] {
  return groups.flatMap((group) => [
    ...group.routes,
    ...collectGroupRoutes(group.children),
  ]);
}

function buildManifestRoute(
  route: ClientManifestRoute,
  method: RouteMethod,
  entry: ClientManifestMethod,
  metadata: DocsRouteMetadata | undefined,
  tags: string[],
): DocsManifestRoute {
  return {
    path: route.path,
    method,
    summary: metadata?.summary ?? entry.descriptor,
    description: metadata?.description,
    tags,
    deprecated: metadata?.deprecated,
    order: metadata?.order,
    schema: entry.schema,
    params: route.params,
    examples: metadata?.examples,
    routeFile: route.routeFile,
  };
}

/** The declared groups, first of each name winning, and how they match. */
function createGroupRegistry(options: DocsManifestOptions): {
  declared: DocsGroupDefinition[];
  registry: GroupRegistry;
} {
  const byName = new Map<string, ResolvedGroup>();
  const declared: DocsGroupDefinition[] = [];
  const pathPatterns = new Map<string, RegExp>();
  for (const group of options.groups ?? []) {
    if (byName.has(group.name)) {
      options.reportUnknown(
        "group",
        `Duplicate group name "${group.name}". The first declaration wins.`,
      );
      continue;
    }
    byName.set(group.name, { definition: group, declaredAt: declared.length });
    declared.push(group);
    if (group.match?.pathRegex !== undefined) {
      pathPatterns.set(group.name, new RegExp(group.match.pathRegex));
    }
  }

  const { defaultGroup } = options;
  return {
    declared,
    registry: {
      byName,
      matchOrder: sortGroupDefinitions([...byName.values()]),
      pathPatterns,
      auto: new Map(),
      fallback: defaultGroup && {
        name: defaultGroup.name,
        label: defaultGroup.label ?? defaultGroup.name,
      },
    },
  };
}

/**
 * The docs manifest for `clientManifest`: every route method that isn't
 * `docs.hidden`, with its tags resolved, in the group tree, and the models
 * the documented routes use.
 */
export function buildDocsManifest(
  clientManifest: ClientManifest,
  options: DocsManifestOptions,
): DocsManifest {
  const tagRegistry = new Map(
    (options.tags ?? []).map((tag) => [tag.name, tag]),
  );
  const { declared, registry } = createGroupRegistry(options);
  const routesByGroup = new Map<string, DocsManifestRoute[]>();
  const ungrouped: DocsManifestRoute[] = [];

  for (const route of clientManifest.routes) {
    for (const method of CLIENT_MANIFEST_METHOD_ORDER) {
      const entry = route.methods[method];
      if (entry === undefined) {
        continue;
      }
      const metadata = docsMetadataOf(entry);
      if (metadata?.hidden) {
        continue;
      }

      const tags = resolveTags(
        metadata?.tags,
        tagRegistry,
        `${method.toUpperCase()} ${route.path}`,
        options.reportUnknown,
      );
      const group = assignGroup(
        registry,
        route.path,
        method,
        tags,
        metadata,
        options.reportUnknown,
      );
      const manifestRoute = buildManifestRoute(
        route,
        method,
        entry,
        metadata,
        tags,
      );

      if (group === undefined) {
        ungrouped.push(manifestRoute);
        continue;
      }
      const list = routesByGroup.get(group.name) ?? [];
      list.push(manifestRoute);
      routesByGroup.set(group.name, list);
    }
  }

  const groupTree = buildGroupTree(
    declared,
    registry,
    routesByGroup,
    options.reportUnknown,
  );
  if (ungrouped.length > 0) {
    groupTree.push({
      name: "__ungrouped",
      label: "Ungrouped",
      routes: sortRoutes(ungrouped),
      children: [],
    });
  }

  // Only the routes that made it into the tree, so a hidden route's models
  // don't show up in the docs.
  const documentedSchemas = collectGroupRoutes(groupTree).flatMap((route) => [
    route.params,
    route.schema,
  ]);

  return {
    version: 2,
    meta: {
      generatedAt: new Date().toISOString(),
      framework: clientManifest.meta.framework,
    },
    tags: (options.tags ?? []).map(toManifestTag),
    models: referencedModels(clientManifest.models, documentedSchemas),
    groups: groupTree,
  };
}
