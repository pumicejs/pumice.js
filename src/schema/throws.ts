import { isDeepStrictEqual } from "node:util";
import type {
  RouteThrowSchema,
  RouteThrowsCodeSchemaMap,
  RouteThrowsSchema,
} from "../types/schema.js";
import {
  isThrowDescriptor,
  isThrowsCodeSchemaMap,
  isZodSchema,
  isZodVoidSchema,
} from "./guards.js";
import {
  zodToSerializableJsonSchema,
  type ManifestModels,
} from "./json-schema.js";

/**
 * The entry a `throws` contract has for an error, or undefined when it lists
 * neither the status nor, for a status with codes, the code.
 */
export function findThrowEntry(
  throws: RouteThrowsSchema | undefined,
  status: number,
  code: string | undefined,
): RouteThrowSchema | undefined {
  const entry = throws?.[status];
  if (!isThrowsCodeSchemaMap(entry)) {
    return entry;
  }
  return code !== undefined && Object.hasOwn(entry, code)
    ? entry[code]
    : undefined;
}

/** The message a `throws` entry declares, if any. */
function declaredMessage(
  entry: RouteThrowSchema | undefined,
): string | undefined {
  return isThrowDescriptor(entry) && entry.message ? entry.message : undefined;
}

/**
 * The declared message for an error thrown without one, or undefined, which
 * leaves the HTTP status text.
 */
export function resolveDefaultThrowMessage(
  throws: RouteThrowsSchema | undefined,
  status: number,
  code?: string,
): string | undefined {
  return declaredMessage(findThrowEntry(throws, status, code));
}

/**
 * One `throws` contract out of everything that can throw on a route: its
 * middlewares and procedures in the order they run, then the route itself.
 *
 * Codes of the same status add up. A status or code two sources declare must
 * carry the same data and issues; the later message wins. Anything else has no
 * single type a client could rely on, so it throws, naming the route (`where`).
 */
export function mergeThrows(
  sources: ReadonlyArray<RouteThrowsSchema | undefined>,
  where: string,
  models: ManifestModels,
): RouteThrowsSchema | undefined {
  const declared = sources.filter((source) => source !== undefined);
  if (declared.length <= 1) {
    return declared[0];
  }

  const merged: RouteThrowsSchema = {};
  for (const source of declared) {
    for (const [key, entry] of Object.entries(source)) {
      const status = Number(key);
      const earlier = merged[status];
      merged[status] =
        earlier === undefined
          ? entry
          : mergeStatus(earlier, entry, `${where}: ${status}`, models);
    }
  }
  return merged;
}

function mergeStatus(
  earlier: RouteThrowSchema | RouteThrowsCodeSchemaMap,
  later: RouteThrowSchema | RouteThrowsCodeSchemaMap,
  label: string,
  models: ManifestModels,
): RouteThrowSchema | RouteThrowsCodeSchemaMap {
  if (isThrowsCodeSchemaMap(earlier) && isThrowsCodeSchemaMap(later)) {
    const codes = { ...earlier };
    for (const [code, entry] of Object.entries(later)) {
      const known = codes[code];
      codes[code] =
        known === undefined
          ? entry
          : mergeEntry(known, entry, `${label} ${code}`, models);
    }
    return codes;
  }

  if (isThrowsCodeSchemaMap(earlier) || isThrowsCodeSchemaMap(later)) {
    throw new Error(
      `${label} is declared with codes in one place and without in another. Give it a code in every .throws() of the route, its procedures and its middleware, or in none.`,
    );
  }

  return mergeEntry(earlier, later, label, models);
}

function mergeEntry(
  earlier: RouteThrowSchema,
  later: RouteThrowSchema,
  label: string,
  models: ManifestModels,
): RouteThrowSchema {
  for (const part of ["data", "issues"] as const) {
    if (
      !isDeepStrictEqual(
        entryPartJson(earlier, part, models),
        entryPartJson(later, part, models),
      )
    ) {
      throw new Error(
        `${label} is declared twice with different ${part}. Use the same schema in every .throws() of the route, its procedures and its middleware, or give each error its own code.`,
      );
    }
  }
  return declaredMessage(later) === undefined ? earlier : later;
}

/** What an entry's `data` or `issues` look like on the wire; undefined for none. */
function entryPartJson(
  entry: RouteThrowSchema,
  part: "data" | "issues",
  models: ManifestModels,
): unknown {
  const schema = isZodSchema(entry)
    ? part === "data"
      ? entry
      : undefined
    : entry[part];
  return schema === undefined || isZodVoidSchema(schema)
    ? undefined
    : zodToSerializableJsonSchema(schema, models, "output");
}
