/**
 * The client manifest (`/@client`, and the base of `/@docs`): every route's
 * contract as JSON, collected as routes register and built on request. Its
 * shape is a contract with the client and docs repositories
 * (`docs/development/contract.md`).
 */
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { RouteSettings } from "./config/routes.js";
import { toPosixPath } from "./parser.js";
import type { RouteConfig } from "./types/config.js";
import type { AllowedFileType } from "./types/file.js";
import type { RouteBeforeValidationHook, RouteMethod } from "./types/route.js";
import type {
  RouteParamsSchema,
  RouteSchema,
  RouteThrowsCodeSchemaMap,
  RouteThrowsSchema,
  RouteResponseSchema,
  RouteStreamSchema,
} from "./types/schema.js";
import {
  isThrowDescriptor,
  isThrowsCodeSchemaMap,
  isZodSchema,
  isZodVoidSchema,
} from "./schema/guards.js";
import {
  DEFAULT_FILE_FIELD_NAME,
  DEFAULT_FILES_FIELD_NAME,
} from "./schema/multipart.js";
import {
  MODEL_REF_PREFIX,
  reachableRefs,
  zodToSerializableJsonSchema,
  type ManifestModels,
} from "./schema/json-schema.js";

/**
 * The fields of `fields` that are set, so an unset one is absent, as the
 * manifest's optional fields are, rather than `undefined`.
 */
function definedFields<TFields extends Record<string, unknown>>(
  fields: TFields,
): { [TKey in keyof TFields]?: Exclude<TFields[TKey], undefined> } {
  // Only the `undefined` values are dropped, which is what the type says.
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as { [TKey in keyof TFields]?: Exclude<TFields[TKey], undefined> };
}

function serializeThrowStatusEntry(
  entry: unknown,
  models: ManifestModels,
): ClientManifestThrowEntry | undefined {
  if (isZodSchema(entry)) {
    return {
      kind: "schema",
      jsonSchema: zodToSerializableJsonSchema(entry, models, "output"),
    };
  }

  if (isThrowDescriptor(entry)) {
    return {
      kind: "descriptor",
      ...(entry.message !== undefined && { message: entry.message }),
      ...(entry.data !== undefined && {
        data: zodToSerializableJsonSchema(entry.data, models, "output"),
      }),
      ...(entry.issues !== undefined && {
        issues: zodToSerializableJsonSchema(entry.issues, models, "output"),
      }),
    };
  }

  if (isThrowsCodeSchemaMap(entry)) {
    return { kind: "codeMap", codes: serializeThrows(entry, models) };
  }

  return undefined;
}

/** A `throws` map, keyed by status or, one level down, by business code. */
function serializeThrows(
  throws: RouteThrowsSchema | RouteThrowsCodeSchemaMap,
  models: ManifestModels,
): Record<string, ClientManifestThrowEntry> {
  const out: Record<string, ClientManifestThrowEntry> = {};
  for (const [key, entry] of Object.entries(throws)) {
    const serialized = serializeThrowStatusEntry(entry, models);
    if (serialized !== undefined) {
      out[key] = serialized;
    }
  }
  return out;
}

function serializeResponse(
  response: RouteResponseSchema,
  models: ManifestModels,
): ClientManifestResponse {
  if (isZodSchema(response)) {
    if (isZodVoidSchema(response)) {
      return { shape: "single", type: "void" };
    }
    return {
      shape: "single",
      jsonSchema: zodToSerializableJsonSchema(response, models, "output"),
    };
  }

  const statuses: Record<string, ClientManifestJsonSchema> = {};
  for (const [status, schema] of Object.entries(response)) {
    if (isZodSchema(schema)) {
      statuses[status] = isZodVoidSchema(schema)
        ? { type: "void" }
        : zodToSerializableJsonSchema(schema, models, "output");
    }
  }
  return { shape: "statusMap", statuses };
}

function serializeStreamEvents(
  events: RouteStreamSchema,
  models: ManifestModels,
): Record<string, ClientManifestJsonSchema> {
  return Object.fromEntries(
    Object.entries(events).map(([name, schema]) => [
      name,
      isZodVoidSchema(schema)
        ? { type: "void" }
        : zodToSerializableJsonSchema(schema, models, "output"),
    ]),
  );
}

function serializeRouteSchema(
  schema: RouteSchema | undefined,
  models: ManifestModels,
): ClientManifestSchema | undefined {
  if (!schema || Object.keys(schema).length === 0) {
    return undefined;
  }

  const result: ClientManifestSchema = {};

  if (schema.body !== undefined && isZodSchema(schema.body)) {
    result.body = zodToSerializableJsonSchema(schema.body, models, "input");
  }
  if (schema.query !== undefined && isZodSchema(schema.query)) {
    result.query = zodToSerializableJsonSchema(schema.query, models, "input");
  }
  if (schema.headers !== undefined && isZodSchema(schema.headers)) {
    result.headers = zodToSerializableJsonSchema(
      schema.headers,
      models,
      "input",
    );
  }
  if (schema.response !== undefined) {
    result.response = serializeResponse(schema.response, models);
  }
  if (schema.stream !== undefined) {
    result.stream = { events: serializeStreamEvents(schema.stream, models) };
  }
  if (schema.throws !== undefined) {
    result.throws = serializeThrows(schema.throws, models);
  }
  if (schema.file !== undefined) {
    const { maxSize, minSize, allowedTypes } = schema.file;
    result.file = {
      fieldName: schema.file.fieldName ?? DEFAULT_FILE_FIELD_NAME,
      ...definedFields({ maxSize, minSize, allowedTypes }),
      required: schema.file.required ?? true,
    };
  }
  if (schema.files !== undefined) {
    const { maxSize, minSize, totalMaxSize, allowedTypes, minCount, maxCount } =
      schema.files;
    result.files = {
      fieldName: schema.files.fieldName ?? DEFAULT_FILES_FIELD_NAME,
      ...definedFields({
        maxSize,
        minSize,
        totalMaxSize,
        allowedTypes,
        minCount,
        maxCount,
      }),
    };
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function serializeRouteParams(
  paramsSchema: RouteParamsSchema | undefined,
  models: ManifestModels,
): ClientManifestJsonSchema | undefined {
  if (!paramsSchema || !isZodSchema(paramsSchema)) {
    return undefined;
  }

  return zodToSerializableJsonSchema(paramsSchema, models, "input");
}

/** Order used when serializing {@link ClientManifestRoute.methods}. */
export const CLIENT_MANIFEST_METHOD_ORDER: readonly RouteMethod[] = [
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "any",
];

/** Route registration fields needed to build the client manifest (no handler). */
export type RouteManifestSource = {
  method: RouteMethod;
  description?: string;
  params?: RouteParamsSchema;
  schema?: RouteSchema;
  config?: RouteConfig<object>;
  beforeValidationHooks?: RouteBeforeValidationHook<object>[];
};

/**
 * A JSON Schema (draft 2020-12) as zod writes it, with dates as ISO date-time
 * strings: in input mode for what a client sends (body, query, headers,
 * params), so a field with a `.default()` is optional and a transform is the
 * type it accepts, and in output mode for what the server sends (responses,
 * throws) and for model bodies. `z.void()`, which JSON Schema can't express,
 * is `{ type: "void" }`.
 *
 * A `$ref` that starts with `#/models/` names an entry of the manifest's
 * top-level `models`; any other `#/…` ref (`#/$defs/__schema0`) points into
 * the schema it appears in.
 */
export type ClientManifestJsonSchema = Record<string, unknown>;

/** A route's success response: one schema for every 2xx, or one per status. */
export type ClientManifestResponse =
  | { shape: "single"; type: "void" }
  | { shape: "single"; jsonSchema: ClientManifestJsonSchema }
  | { shape: "statusMap"; statuses: Record<string, ClientManifestJsonSchema> };

/**
 * One `throws` entry: a payload schema, a descriptor (`message`, `data`,
 * `issues`), or a map of business codes to either.
 */
export type ClientManifestThrowEntry =
  | { kind: "schema"; jsonSchema: ClientManifestJsonSchema }
  | {
      kind: "descriptor";
      message?: string;
      data?: ClientManifestJsonSchema;
      issues?: ClientManifestJsonSchema;
    }
  | { kind: "codeMap"; codes: Record<string, ClientManifestThrowEntry> };

/**
 * A streaming route's events: each name with the schema of its data. They are
 * sent as `text/event-stream`, followed by `@end`, or by `@error` with the
 * error envelope and its `status`.
 */
export type ClientManifestStream = {
  events: Record<string, ClientManifestJsonSchema>;
};

/** A `.file()` upload, with its defaults filled in. */
export type ClientManifestFile = {
  fieldName: string;
  maxSize?: number;
  minSize?: number;
  allowedTypes?: AllowedFileType[];
  required: boolean;
};

/** A `.files()` upload, with its default field name filled in. */
export type ClientManifestFiles = {
  fieldName: string;
  maxSize?: number;
  minSize?: number;
  totalMaxSize?: number;
  allowedTypes?: AllowedFileType[];
  minCount?: number;
  maxCount?: number;
};

/**
 * One method's contract: the request parts, the success response or the
 * stream's events, the declared throws (keyed by status) and the uploads.
 * Parts the route didn't declare are absent.
 */
export type ClientManifestSchema = {
  body?: ClientManifestJsonSchema;
  query?: ClientManifestJsonSchema;
  headers?: ClientManifestJsonSchema;
  response?: ClientManifestResponse;
  /** In place of `response` on a route that streams events. */
  stream?: ClientManifestStream;
  throws?: Record<string, ClientManifestThrowEntry>;
  file?: ClientManifestFile;
  files?: ClientManifestFiles;
};

/** Per-HTTP-method entry under {@link ClientManifestRoute.methods}. */
export type ClientManifestMethod = {
  descriptor?: string;
  effectiveConfig: Record<string, unknown>;
  beforeValidationHooksCount: number;
  schema?: ClientManifestSchema;
};

/**
 * One URL path in the client manifest: source file, route-level config, path params,
 * and a {@link ClientManifestRoute.methods} map (method-specific schema, hooks, merged config).
 */
export type ClientManifestRoute = {
  path: string;
  routeFile: string;
  routeLevelConfig: Record<string, unknown>;
  params?: ClientManifestJsonSchema;
  methods: Partial<Record<RouteMethod, ClientManifestMethod>>;
};

/** A manifest's routes by URL path. */
export type ClientManifestRoutesByPath = Map<string, ClientManifestRoute>;

/**
 * A method as registered: its manifest entry, but with the settings it runs
 * with in place of `effectiveConfig`, which depends on the server's defaults
 * when the manifest is built.
 */
type RegisteredManifestMethod = Omit<
  ClientManifestMethod,
  "effectiveConfig"
> & {
  settings: (defaults: RouteConfig<object>) => RouteSettings;
};

type RegisteredManifestRoute = Omit<ClientManifestRoute, "methods"> & {
  methods: Partial<Record<RouteMethod, RegisteredManifestMethod>>;
};

/** The routes registered so far, by URL path, for {@link finalizeClientManifest}. */
export type RegisteredManifestRoutes = Map<string, RegisteredManifestRoute>;

export type ClientManifestFramework = {
  name: string;
  version: string;
};

export type ClientManifestMeta = {
  /** When this manifest payload was built (ISO-8601). */
  generatedAt: string;
  /**
   * When the HTTP server reported `listening` (ISO-8601).
   * Omitted if the manifest is requested before the server has listened.
   */
  listeningSince?: string;
  framework: ClientManifestFramework;
};

export type ClientManifest = {
  version: 4;
  meta: ClientManifestMeta;
  defaultRouteConfig: Record<string, unknown>;
  /**
   * The declared models' bodies by name, in declaration order (`{}` when there
   * are none). `/@client` keeps those its routes reach; see
   * {@link referencedModels}.
   */
  models: Record<string, ClientManifestJsonSchema>;
  routes: ClientManifestRoute[];
};

let cachedFramework: ClientManifestFramework | undefined;

/** The name and version of this package, read once from its package.json. */
function getServerFrameworkMetadata(): ClientManifestFramework {
  if (cachedFramework) {
    return cachedFramework;
  }

  const packageJsonPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "package.json",
  );
  const raw = readFileSync(packageJsonPath, "utf8");
  // Only the two fields are read, and each is checked for absence.
  const pkg = JSON.parse(raw) as { name?: string; version?: string };
  cachedFramework = {
    name: pkg.name ?? "pumice.js",
    version: pkg.version ?? "0.0.0",
  };
  return cachedFramework;
}

/**
 * A JSON copy of `value`: what the manifest sends, without what JSON can't
 * hold (functions in a config, `undefined`), and detached from the routes'
 * own objects.
 */
function jsonCopy<TValue>(value: TValue): TValue {
  // A JSON round trip of a JSON-shaped value is that shape.
  return JSON.parse(JSON.stringify(value)) as TValue;
}

/**
 * Records one route method for the manifest: its schemas serialized now,
 * against the declared models, and its config once the manifest is built.
 * The first method registered for a path gives it its file and params.
 */
export function appendClientManifestRoute(
  routesByPath: RegisteredManifestRoutes,
  options: {
    rootDirPath: string;
    routeFilePath: string;
    urlPath: string;
    definition: RouteManifestSource;
    /** The settings the route runs with, the pipeline's own. */
    settings: (defaults: RouteConfig<object>) => RouteSettings;
    models: ManifestModels;
  },
): void {
  const { rootDirPath, routeFilePath, urlPath, definition, settings, models } =
    options;

  const schema = serializeRouteSchema(definition.schema, models);
  const methodEntry: RegisteredManifestMethod = {
    ...(definition.description !== undefined && {
      descriptor: definition.description,
    }),
    settings,
    beforeValidationHooksCount: definition.beforeValidationHooks?.length ?? 0,
    ...(schema !== undefined && { schema }),
  };

  let routeEntry = routesByPath.get(urlPath);
  if (!routeEntry) {
    const params = serializeRouteParams(definition.params, models);
    routeEntry = {
      path: urlPath,
      routeFile: toPosixPath(relative(rootDirPath, routeFilePath)),
      routeLevelConfig: jsonCopy({ ...definition.config }),
      ...(params !== undefined && { params }),
      methods: {},
    };
    routesByPath.set(urlPath, routeEntry);
  } else if (routeEntry.params === undefined) {
    const params = serializeRouteParams(definition.params, models);
    if (params !== undefined) {
      routeEntry.params = params;
    }
  }

  routeEntry.methods[definition.method] = methodEntry;
}

/**
 * A method's config as the manifest states it: merged with the defaults and,
 * for a method that takes a body, with the limit that actually applies (the
 * 1 MiB default, or the raise for declared uploads), so clients and docs can
 * state it.
 */
function manifestMethod(
  method: RouteMethod,
  entry: RegisteredManifestMethod,
  defaults: RouteConfig<object>,
): ClientManifestMethod {
  const { descriptor, beforeValidationHooksCount, schema } = entry;
  const { config, bodyLimit } = entry.settings(defaults);
  // In the manifest's key order, which the contract fixtures pin.
  return {
    ...(descriptor !== undefined && { descriptor }),
    effectiveConfig:
      method === "get" ? { ...config } : { ...config, bodyLimit },
    beforeValidationHooksCount,
    ...(schema !== undefined && { schema }),
  };
}

export type FinalizeClientManifestOptions = {
  listeningSince?: string | undefined;
};

/**
 * The manifest of the routes registered so far, under the server's defaults
 * as they are now: routes sorted by path, methods in
 * {@link CLIENT_MANIFEST_METHOD_ORDER}, every declared model. A fresh copy
 * each time, so a caller may change it.
 */
export function finalizeClientManifest(
  defaultRouteConfig: RouteConfig<object>,
  routesByPath: ReadonlyMap<string, RegisteredManifestRoute>,
  models: Record<string, ClientManifestJsonSchema>,
  options: FinalizeClientManifestOptions = {},
): ClientManifest {
  const routes = [...routesByPath.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(({ methods, ...route }): ClientManifestRoute => {
      const built: Partial<Record<RouteMethod, ClientManifestMethod>> = {};
      for (const method of CLIENT_MANIFEST_METHOD_ORDER) {
        const entry = methods[method];
        if (entry !== undefined) {
          built[method] = manifestMethod(method, entry, defaultRouteConfig);
        }
      }
      return jsonCopy({ ...route, methods: built });
    });

  return {
    version: 4,
    meta: {
      generatedAt: new Date().toISOString(),
      ...(options.listeningSince !== undefined && {
        listeningSince: options.listeningSince,
      }),
      framework: getServerFrameworkMetadata(),
    },
    defaultRouteConfig: jsonCopy({ ...defaultRouteConfig }),
    models: jsonCopy(models),
    routes,
  };
}

/**
 * The models that `schemas` (route schemas, params) point at, directly or
 * through other models, in declaration order. Each manifest lists only these.
 */
export function referencedModels(
  models: Readonly<Record<string, ClientManifestJsonSchema>>,
  schemas: readonly unknown[],
): Record<string, ClientManifestJsonSchema> {
  const reached = reachableRefs(schemas, MODEL_REF_PREFIX, models);
  return Object.fromEntries(
    Object.entries(models).filter(([name]) => reached.has(name)),
  );
}
