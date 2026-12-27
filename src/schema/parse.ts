import type { z } from "zod";
import { memoizeByObject } from "../utils/memoize.js";

/**
 * The checks that can't return a promise. The others run the app's code
 * (`custom`: `.refine()`, `.superRefine()`, `.check()`) or another schema
 * (`property`, `properties`).
 */
const SYNC_CHECKS: ReadonlySet<string> = new Set([
  "bigint_format",
  "greater_than",
  "length_equals",
  "less_than",
  "max_length",
  "max_size",
  "mime_type",
  "min_length",
  "min_size",
  "multiple_of",
  "number_format",
  // `.trim()`, `.toLowerCase()`, `.overwrite()`: zod uses what they return as
  // it is and never awaits it.
  "overwrite",
  "size_equals",
  "string_format",
]);

/**
 * Whether nothing in `schema` can be async, so it parses the same without
 * zod's async mode.
 *
 * Only what is known to be sync counts. A function of the app's may return a
 * promise without saying so, and so may a kind of schema that isn't listed
 * here, such as one a later zod adds.
 */
export function isCertainlySync(
  schema: z.core.$ZodType,
  visited: Set<z.core.$ZodType> = new Set(),
): boolean {
  // A schema that contains itself is as sync as the rest of it.
  if (visited.has(schema)) {
    return true;
  }
  visited.add(schema);

  const areSync = (
    ...schemas: ReadonlyArray<z.core.$ZodType | null | undefined>
  ): boolean =>
    schemas.every((inner) => !inner || isCertainlySync(inner, visited));

  // `$ZodType` is the base of every schema; `$ZodTypes` is the union of zod's
  // own, which `type` tells apart.
  const { def } = (schema as z.core.$ZodTypes)._zod;
  if (
    !(def.checks ?? []).every(({ _zod }) => SYNC_CHECKS.has(_zod.def.check))
  ) {
    return false;
  }

  switch (def.type) {
    case "any":
    case "bigint":
    case "boolean":
    case "date":
    case "enum":
    case "file":
    case "literal":
    case "nan":
    case "never":
    case "null":
    case "number":
    case "string":
    case "symbol":
    case "template_literal":
    case "undefined":
    case "unknown":
    case "void":
      return true;
    case "array":
      return areSync(def.element);
    case "object":
      return areSync(def.catchall, ...Object.values(def.shape));
    case "tuple":
      return areSync(def.rest, ...def.items);
    case "record":
    case "map":
      return areSync(def.keyType, def.valueType);
    case "set":
      return areSync(def.valueType);
    case "union":
      return areSync(...def.options);
    case "intersection":
      return areSync(def.left, def.right);
    case "catch":
    case "default":
    case "nonoptional":
    case "nullable":
    case "optional":
    case "prefault":
    case "readonly":
    case "success":
      return areSync(def.innerType);
    case "pipe":
      // A codec is a pipe with a function of the app's in the middle.
      return !("transform" in def) && areSync(def.in, def.out);
    default:
      return false;
  }
}

const parsesInSyncMode = memoizeByObject((schema: z.ZodTypeAny) =>
  isCertainlySync(schema),
);

/**
 * Parses `value` with a schema of the app's, async refinements and transforms
 * included. Without any, it parses in zod's sync mode: only that one runs the
 * code zod compiles for object schemas, which is several times faster.
 */
export async function parseWithSchema<TSchema extends z.ZodTypeAny>(
  schema: TSchema,
  value: unknown,
): Promise<z.ZodSafeParseResult<z.output<TSchema>>> {
  return parsesInSyncMode(schema)
    ? schema.safeParse(value)
    : schema.safeParseAsync(value);
}
