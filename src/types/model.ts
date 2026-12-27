import type { z } from "zod";

/**
 * A named schema that the manifests describe once and route schemas point at.
 *
 * Declared with `server.models([...])` (or `ServerBuilder.models`, or
 * `new Server({ models })`) before routes load. Routes keep passing their
 * schemas as before: a route schema that is this instance (or a `.describe()`,
 * `.meta()`, `.refine()` or `.brand()` of it, wherever it sits) becomes
 * `{ "$ref": "#/models/<name>" }` in `/@client` and `/@docs`, and an object
 * that adds properties to it becomes `allOf` of that ref and the extra
 * properties. See `docs/concepts/models.md`.
 */
export type ModelDefinition = {
  /**
   * PascalCase (`^[A-Z][A-Za-z0-9]*$`) and unique on the server. It is the
   * model's key in the manifests' `models` (`#/models/<name>`), and the name
   * generated clients and docs give it.
   */
  name: string;
  /** The schema routes use. Anything but `z.void()`. */
  schema: z.ZodTypeAny;
  /**
   * Markdown for the model's docs page and its generated type. Defaults to
   * the schema's own `.describe()` text.
   */
  description?: string;
};

type UpperLetter =
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F"
  | "G"
  | "H"
  | "I"
  | "J"
  | "K"
  | "L"
  | "M"
  | "N"
  | "O"
  | "P"
  | "Q"
  | "R"
  | "S"
  | "T"
  | "U"
  | "V"
  | "W"
  | "X"
  | "Y"
  | "Z";
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

/** Whether every character of `TRest` is a letter or a digit. */
type IsAlphanumeric<TRest extends string> = TRest extends ""
  ? true
  : TRest extends `${infer TFirst}${infer TTail}`
    ? TFirst extends UpperLetter | Lowercase<UpperLetter> | Digit
      ? IsAlphanumeric<TTail>
      : false
    : false;

/**
 * Whether `TName` matches `^[A-Z][A-Za-z0-9]*$`, as `models()` checks at
 * runtime. A `string` the compiler can't see the value of passes.
 */
type IsModelName<TName extends string> = string extends TName
  ? true
  : TName extends `${infer TFirst}${infer TRest}`
    ? TFirst extends UpperLetter
      ? IsAlphanumeric<TRest>
      : false
    : false;

/**
 * One definition as `models()` takes it: a name that isn't PascalCase and a
 * `z.void()` schema become their reasons, so each is an error at its key that
 * says why instead of a throw at startup, and a key `ModelDefinition` doesn't
 * have is `never`, as it would be without the generic.
 */
type CheckedModelDefinition<TDefinition> = TDefinition extends {
  name: infer TName extends string;
  schema: infer TSchema;
}
  ? {
      [TKey in keyof TDefinition]: TKey extends "name"
        ? IsModelName<TName> extends true
          ? TDefinition[TKey]
          : `Model name "${TName}" isn't PascalCase: a capital letter, then letters and digits`
        : TKey extends "schema"
          ? TSchema extends z.ZodVoid
            ? `Model "${TName}" is z.void(): a model describes a value`
            : TDefinition[TKey]
          : TKey extends keyof ModelDefinition
            ? TDefinition[TKey]
            : never;
    }
  : TDefinition;

/**
 * The argument type of `models(definitions)`: each definition checked by
 * {@link CheckedModelDefinition}. Names are checked where the compiler sees
 * them, written in the call or `as const`; an array declared with
 * `satisfies ModelDefinition[]` widens them to `string`, and the runtime
 * check covers it.
 */
export type CheckedModelDefinitions<
  TDefinitions extends readonly ModelDefinition[],
> = {
  [TIndex in keyof TDefinitions]: CheckedModelDefinition<TDefinitions[TIndex]>;
};
