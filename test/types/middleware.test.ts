/**
 * What the middleware builder's types take and refuse. `c.error` in a
 * middleware is covered by `test/throws.test.ts`.
 *
 * Every chain sits in a function that is never called: the compiler checks
 * it (`tsc` includes `test/`), Vitest only sees a function.
 */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { describe, expect, expectTypeOf, it } from "vitest";
import { server, type User } from "./server.js";

describe("the middleware builder's types", () => {
  it("give a context that Hono helpers and (c: Context) functions take", () => {
    const compiles = () => {
      const isStaff = (c: Context) => c.req.header("x-staff") === "1";
      server.middleware().handle(async (c, next) => {
        if (!isStaff(c) || getCookie(c, "session") === undefined) {
          throw c.error({ status: 403 });
        }
        return next();
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("leave out c.json and c.body, which would skip the envelope", () => {
    const compiles = () => {
      server.middleware().handle((c, next) => {
        // @ts-expect-error throw c.error(...) or return a Response instead
        c.json({ ok: false }, 403);
        // @ts-expect-error throw c.error(...) or return a Response instead
        c.body("raw");
        return next();
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("refine c.auth.data by the server's default config, not a route's", () => {
    const compiles = () => {
      server.middleware().handle((c, next) => {
        expectTypeOf(c.auth.data).toEqualTypeOf<{ user: User }>();
        expectTypeOf(c.ratelimiting).not.toBeAny();
        return next();
      });
    };
    expect(compiles).toBeTypeOf("function");
  });

  it("take a handler that returns a Response, next()'s result or nothing", () => {
    const compiles = () => {
      server.middleware().handle(() => new Response(null, { status: 204 }));
      server.middleware().handle((_c, next) => next());
      server.middleware().handle(async (_c, next) => {
        await next();
      });
    };
    expect(compiles).toBeTypeOf("function");
  });
});
