/**
 * What the procedure builder's types take and refuse. `c.error` in a
 * procedure is covered by `test/throws.test.ts`.
 *
 * Every chain sits in a function that is never called: the compiler checks
 * it (`tsc` includes `test/`), Vitest only sees a function.
 */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "pumice.js";
import { server, type User } from "./server.js";

describe("the procedure builder's types", () => {
  it("make the factory's config optional unless a key is required", () => {
    const compiles = () => {
      const optional = server
        .procedure()
        .config<{ skipOwnershipCheck?: boolean }>()
        .handle(() => {});
      optional();
      optional({ skipOwnershipCheck: true });

      const required = server
        .procedure()
        .config<{ minRole: "staff" | "admin" }>()
        .handle((c) => {
          expectTypeOf(c.config).toEqualTypeOf<{
            minRole: "staff" | "admin";
          }>();
        });
      required({ minRole: "admin" });
      // @ts-expect-error minRole is required
      required();
      // @ts-expect-error not one of the declared roles
      required({ minRole: "owner" });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("type c.params from the procedure's own schema", () => {
    const compiles = () => {
      server
        .procedure()
        .params(z.object({ userId: z.coerce.number() }))
        .handle((c) => {
          expectTypeOf(c.params).toEqualTypeOf<{ userId: number }>();
        });
      server.procedure().handle((c) => {
        expectTypeOf(c.params).toEqualTypeOf<{}>();
      });
      // @ts-expect-error path params arrive as an object
      server.procedure().params(z.string());
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("contribute the returned keys to c.procedures, and nothing for void", () => {
    const compiles = () => {
      const ada: User = { id: 1, name: "Ada", role: "user" };
      const user = server.procedure().handle(async () => ({ user: ada }));
      const audit = server.procedure().handle(() => {});
      server
        .route()
        .procedure(user())
        .procedure(audit())
        .get()
        .handle((c) => {
          expectTypeOf(c.procedures).toEqualTypeOf<{ user: User }>();
        });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refine c.auth.data by the server's default config", () => {
    const compiles = () => {
      server.procedure().handle((c) => {
        expectTypeOf(c.auth.data).toEqualTypeOf<{ user: User }>();
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("give a context that Hono helpers take, without c.json and c.body", () => {
    const compiles = () => {
      const takesContext = (_c: Context) => {};
      server.procedure().handle((c) => {
        takesContext(c);
        getCookie(c, "session");
        // @ts-expect-error a procedure contributes values, it doesn't respond
        c.json({ ok: true });
        // @ts-expect-error a procedure doesn't respond
        c.body("raw");
      });
    };
    expect(compiles).toBeTypeOf("function");
  });
});
