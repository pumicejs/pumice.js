/**
 * What `models()` takes and refuses, on the builder and on the server.
 *
 * Every call sits in a function that is never called: the compiler checks it
 * (`tsc` includes `test/`), Vitest only sees a function.
 */
import { describe, expect, it } from "vitest";
import { Server, ServerBuilder, z, type ModelDefinition } from "pumice.js";

const UserSchema = z.object({ id: z.number() });

describe("the models() types", () => {
  it("take PascalCase names and any schema but z.void()", () => {
    const compiles = () => {
      new ServerBuilder().models([
        { name: "User", schema: UserSchema, description: "Someone." },
        { name: "Board2", schema: z.string() },
      ]);
      new Server().models([{ name: "User", schema: UserSchema }]);
      // A name the compiler can't see is left to the runtime check.
      const name: string = "user";
      new ServerBuilder().models([{ name, schema: UserSchema }]);
      const MODELS = [
        { name: "User", schema: UserSchema },
      ] satisfies ModelDefinition[];
      new ServerBuilder().models(MODELS);
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refuse a name that isn't PascalCase, a z.void() model and unknown keys", () => {
    const compiles = () => {
      const builder = new ServerBuilder();
      // @ts-expect-error a model name starts with a capital letter
      builder.models([{ name: "user", schema: UserSchema }]);
      // @ts-expect-error a model name is letters and digits
      builder.models([{ name: "User-Card", schema: UserSchema }]);
      // @ts-expect-error a model name isn't empty
      builder.models([{ name: "", schema: UserSchema }]);
      // @ts-expect-error a model describes a value
      new Server().models([{ name: "Nothing", schema: z.void() }]);
      const MODELS = [
        { name: "Nothing", schema: z.void() },
      ] satisfies ModelDefinition[];
      // @ts-expect-error a model describes a value, in a declared array too
      builder.models(MODELS);
      // @ts-expect-error `descripton` isn't a key of ModelDefinition
      builder.models([{ name: "User", schema: UserSchema, descripton: "" }]);
    };
    expect(compiles).toBeTypeOf("function");
  });
});
