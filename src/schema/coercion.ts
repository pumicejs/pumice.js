/**
 * Turning the strings a query, a path or a form arrives as into the numbers
 * and booleans the route's schema asks for, so a plain `z.number()` works
 * there without `z.coerce`.
 */
import { toJSONSchema, type z } from "zod";
import { memoizeByObject } from "../utils/memoize.js";

/** What a string is turned into before the schema sees it. */
type CoercionKind = "number" | "boolean";

/**
 * Collects every concrete JSON Schema type referenced by a property schema —
 * walking `type` (string or array), `anyOf`, and `oneOf` branches.
 *
 * Zod v4 emits nullable/optional/union schemas as `{ anyOf: [...] }` rather
 * than a top-level `type: [...]`, so we need to recurse to detect numeric or
 * boolean payloads inside e.g. `z.number().nullable()`.
 */
function collectJsonSchemaTypes(schema: unknown, types: Set<string>): void {
  if (typeof schema !== "object" || schema === null) {
    return;
  }
  // Any object; each of the three is checked before it's used.
  const { type, anyOf, oneOf } = schema as {
    type?: unknown;
    anyOf?: unknown;
    oneOf?: unknown;
  };

  for (const entry of Array.isArray(type) ? type : [type]) {
    if (typeof entry === "string") {
      types.add(entry);
    }
  }
  for (const branches of [anyOf, oneOf]) {
    if (Array.isArray(branches)) {
      for (const branch of branches) {
        collectJsonSchemaTypes(branch, types);
      }
    }
  }
}

/**
 * Decides how a string for one property should be coerced before validation.
 *
 * - `"number"` if every non-`null` branch of the property schema is numeric
 *   (`number` / `integer`), e.g. `z.number()`, `z.number().nullable()`.
 * - `"boolean"` if every non-`null` branch is `boolean`.
 * - `undefined` for ambiguous shapes like `z.union([z.string(), z.number()])`,
 *   where coercing would silently change a value the user explicitly allowed
 *   as a string.
 */
function coercionKindOf(propertySchema: unknown): CoercionKind | undefined {
  const types = new Set<string>();
  collectJsonSchemaTypes(propertySchema, types);
  types.delete("null");

  if (types.size === 0) {
    return undefined;
  }
  const all = [...types];
  if (all.every((type) => type === "number" || type === "integer")) {
    return "number";
  }
  if (all.every((type) => type === "boolean")) {
    return "boolean";
  }
  return undefined;
}

/**
 * Maps top-level object keys to the coercion kind their schema demands —
 * shared by multipart bodies, query strings and path params (all arrive as
 * strings, whatever the schema declares).
 *
 * Once per schema: converting it to JSON Schema for every request would be
 * about a third of the work of a small one.
 */
const coercionKindsOf = memoizeByObject((schema: z.ZodTypeAny) => {
  const kinds = new Map<string, CoercionKind>();
  // Zod's JSON Schema output type is an open record; only these two keys are read.
  const jsonSchema = toJSONSchema(schema, { unrepresentable: "any" }) as {
    type?: unknown;
    properties?: Record<string, unknown>;
  };

  if (jsonSchema.type !== "object" || !jsonSchema.properties) {
    return kinds;
  }
  for (const [key, propertySchema] of Object.entries(jsonSchema.properties)) {
    const kind = coercionKindOf(propertySchema);
    if (kind) {
      kinds.set(key, kind);
    }
  }
  return kinds;
});

/**
 * `value` as a number or boolean, when it reads as one; otherwise unchanged,
 * so the schema reports it. `"1"` and `"0"` are booleans too, as HTML forms
 * send them.
 */
function coerceString(
  value: string,
  kind: CoercionKind,
): string | number | boolean {
  if (kind === "number") {
    if (value.trim() === "") {
      return value;
    }
    const numericValue = Number(value);
    return Number.isNaN(numericValue) ? value : numericValue;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") {
    return true;
  }
  if (normalized === "false" || normalized === "0") {
    return false;
  }
  return value;
}

/**
 * The string fields of `data` (a form body or a query) coerced to what
 * `schema` asks for, each item of a repeated field included; anything else
 * as it was. A copy when anything is coerced: `data` itself is left alone.
 */
export function coerceStringFields(
  data: Record<string, unknown>,
  schema: z.ZodTypeAny,
): Record<string, unknown> {
  const kinds = coercionKindsOf(schema);
  if (kinds.size === 0) {
    return data;
  }

  const coerce = (value: unknown, kind: CoercionKind) =>
    typeof value === "string" ? coerceString(value, kind) : value;
  const out: Record<string, unknown> = { ...data };
  for (const [key, kind] of kinds) {
    if (Object.hasOwn(out, key)) {
      const value = out[key];
      out[key] = Array.isArray(value)
        ? value.map((entry) => coerce(entry, kind))
        : coerce(value, kind);
    }
  }
  return out;
}

/**
 * The path params of a request, coerced to what `schema` asks for; all
 * strings without one.
 */
export function coercePathParams(
  params: Readonly<Record<string, string>>,
  schema: z.ZodTypeAny | undefined,
): Record<string, string | number | boolean> {
  const kinds = schema ? coercionKindsOf(schema) : undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    const kind = kinds?.get(key);
    out[key] = kind ? coerceString(value, kind) : value;
  }
  return out;
}
