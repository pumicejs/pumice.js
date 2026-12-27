import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "pumice.js";
import { ModelRegistry } from "../src/schema/models.js";
import { manifestModels, serializeModels } from "../src/schema/json-schema.js";
import { mergeThrows } from "../src/schema/throws.js";
import type { RouteThrowsSchema } from "../src/types/schema.js";
import { call } from "./helpers.js";
import { server } from "./fixtures/apps/throws/server.js";
import { server as conflicting } from "./fixtures/apps/throws-conflict/server.js";

beforeAll(async () => {
  await server.load();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const patch = (postId: string) =>
  call(server, `/posts/${postId}`, { method: "PATCH" });

describe("throws declared by a procedure", () => {
  it("are sent as declared on a route that declares others", async () => {
    const missing = await patch("missing");
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({
      code: "API_ERROR",
      message: "No such post.",
    });

    const locked = await patch("locked");
    expect(locked.status).toBe(403);
    expect(locked.body).toEqual({
      code: "LOCKED",
      message: "This post is locked.",
      data: { until: "2027-01-01" },
    });
  });

  it("leave the route's own throws as they are", async () => {
    const taken = await patch("taken");
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("TITLE_TAKEN");
    expect(taken.body.data).toEqual({ existingId: "7" });
  });

  it("are checked against their declared data (P§2.5)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await patch("bad-data");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "An error occurred in a route procedure.",
    });
    expect(log).toHaveBeenCalledWith(
      "[ProcedureError] PATCH /posts/bad-data -> 403 LOCKED",
      expect.objectContaining({
        violation: "Its data doesn't match its .throws() declaration.",
      }),
    );
  });

  it("don't restrict the handler of a route that declares none", async () => {
    const res = await call(server, "/plain/1");
    expect(res.status).toBe(418);
    expect(res.body.data).toEqual({ kept: true });
  });

  it("reach the manifest with the route's, for the methods the procedure runs on", () => {
    const route = server
      .getClientManifest()
      .routes.find(({ path }) => path === "/posts/:postId");
    expect(route?.methods.patch?.schema?.throws).toEqual({
      403: {
        kind: "codeMap",
        codes: {
          NOT_OWNER: { kind: "descriptor", message: "This isn't your post." },
          LOCKED: {
            kind: "descriptor",
            message: "This post is locked.",
            data: expect.objectContaining({ required: ["until"] }),
          },
          READ_ONLY: { kind: "descriptor", message: "Read-only mode." },
        },
      },
      404: { kind: "descriptor", message: "No such post." },
      409: {
        kind: "codeMap",
        codes: { TITLE_TAKEN: expect.objectContaining({ kind: "descriptor" }) },
      },
    });
    expect(route?.methods.delete?.schema?.throws).toEqual({
      402: { kind: "descriptor" },
      403: expect.objectContaining({ kind: "codeMap" }),
      404: { kind: "descriptor", message: "No such post." },
      423: { kind: "codeMap", codes: { FROZEN: { kind: "descriptor" } } },
    });
  });

  it("stop the server from loading when they contradict the route's", async () => {
    await expect(conflicting.load()).rejects.toThrow(
      /GET \/: 403 is declared with codes in one place and without in another/,
    );
  });

  it("type c.error in the procedure's handler", () => {
    const declared = server.procedure().throws({
      404: z.void(),
      403: { NOT_OWNER: { data: z.object({ ownerId: z.string() }) } },
    });
    // Compiled, never run: what the types take and refuse.
    declared.handle((c) => {
      c.error({ status: 404 });
      c.error({
        status: 403,
        code: "NOT_OWNER",
        data: { ownerId: "1" },
      });
      // @ts-expect-error 409 isn't declared
      c.error({ status: 409 });
      // @ts-expect-error the declared data is missing
      c.error({ status: 403, code: "NOT_OWNER" });
    });
    server.procedure().handle((c) => {
      c.error({ status: 409, code: "ANY_4XX", data: { any: "data" } });
      // @ts-expect-error only a 4xx can be thrown
      c.error({ status: 500 });
    });
    // @ts-expect-error only a 4xx can be declared
    server.procedure().throws({ 500: z.void() });
  });
});

describe("throws declared by a middleware", () => {
  const reports = (method: "GET" | "POST", fail?: string) =>
    call(server, "/staff/reports", {
      method,
      headers: fail === undefined ? {} : { "x-fail": fail },
    });

  it("are sent as declared, before and after next()", async () => {
    const suspended = await reports("GET", "suspended");
    expect(suspended.status).toBe(403);
    expect(suspended.body).toEqual({
      code: "SUSPENDED",
      message: "Your account is suspended.",
      data: { until: "2027-01-01" },
    });

    const closed = await reports("POST", "after-next");
    expect(closed.status).toBe(451);
    expect(closed.body.message).toBe("Reports are closed.");

    expect((await reports("POST")).body.data).toEqual({ filed: true });
  });

  it("stop the request when they are returned instead of thrown", async () => {
    const res = await reports("POST", "returned");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("STAFF_ONLY");
  });

  it("take the message of a route that rewords them", async () => {
    const get = await reports("GET", "staff-only");
    expect(get.body.message).toBe("Staff only.");
    const post = await reports("POST", "staff-only");
    expect(post.body.message).toBe("Only staff can file reports.");
  });

  it("are checked against their declared data (P§2.5)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await reports("GET", "bad-data");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "An error occurred in a middleware.",
    });
    expect(log).toHaveBeenCalledWith(
      "[MiddlewareError] GET /staff/reports -> 403 SUSPENDED",
      expect.objectContaining({
        violation: "Its data doesn't match its .throws() declaration.",
      }),
    );
  });

  it("make its other 4xx undeclared, but not the handler's", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const undeclared = await reports("GET", "undeclared");
    expect(undeclared.status).toBe(410);
    expect(undeclared.body).not.toHaveProperty("data");
    expect(warn.mock.calls[0]?.[0]).toMatch(
      /^\[UndeclaredError\] GET \/staff\/reports -> 410 GONE/,
    );

    const handler = await reports("GET");
    expect(handler.status).toBe(418);
    expect(handler.body.data).toEqual({ kept: true });
  });

  it("don't restrict a middleware that declares none", async () => {
    const res = await call(server, "/plain/1", {
      headers: { "x-fail": "open" },
    });
    expect(res.status).toBe(409);
    expect(res.body.data).toEqual({ kept: true });
  });

  it("reach the manifest of every route below, with the procedures' and the route's", () => {
    const route = server
      .getClientManifest()
      .routes.find(({ path }) => path === "/staff/reports");
    const suspended = {
      kind: "descriptor",
      message: "Your account is suspended.",
      data: expect.objectContaining({ required: ["until"] }),
    };
    expect(route?.methods.get?.schema?.throws).toEqual({
      403: {
        kind: "codeMap",
        codes: {
          STAFF_ONLY: { kind: "descriptor", message: "Staff only." },
          SUSPENDED: suspended,
        },
      },
      451: { kind: "descriptor", message: "Reports are closed." },
    });
    expect(route?.methods.post?.schema?.throws).toMatchObject({
      402: { kind: "descriptor" },
      403: {
        kind: "codeMap",
        codes: {
          STAFF_ONLY: { message: "Only staff can file reports." },
          SUSPENDED: suspended,
          READ_ONLY: { message: "Read-only mode." },
        },
      },
    });
  });

  it("type c.error in the middleware's handler", () => {
    // `server.middleware()` works while files load; its type works anywhere.
    const middleware = () => server.middleware();
    // Compiled, never run: what the types take and refuse.
    void (() => {
      middleware()
        .throws({
          403: { SUSPENDED: { data: z.object({ until: z.string() }) } },
        })
        .describe("keeps the declared errors")
        .handle((c, next) => {
          c.error({
            status: 403,
            code: "SUSPENDED",
            data: { until: "2027-01-01" },
          });
          // @ts-expect-error 404 isn't declared
          c.error({ status: 404 });
          // @ts-expect-error the declared data is missing
          c.error({ status: 403, code: "SUSPENDED" });
          return next();
        });
      middleware().handle((c, next) => {
        c.error({ status: 409, code: "ANY_4XX", data: { any: "data" } });
        // @ts-expect-error only a 4xx can be thrown
        c.error({ status: 500 });
        return next();
      });
      // @ts-expect-error an error is thrown, not returned
      middleware().handle((c) => c.error({ status: 403 }));
      // @ts-expect-error only a 4xx can be declared
      middleware().throws({ 500: z.void() });
    });
  });
});

describe("a 4xx the contract doesn't list", () => {
  it("is sent as itself, without its data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const status = await patch("undeclared-status");
    expect(status.status).toBe(410);
    expect(status.body).toEqual({ code: "GONE", message: "Deleted." });

    const code = await patch("undeclared-code");
    expect(code.status).toBe(403);
    expect(code.body.code).toBe("OTHER");
  });

  it("is reported once per route, status and code", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const remove = () =>
      call(server, "/posts/undeclared-status", { method: "DELETE" });
    await remove();
    await remove();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(
      /^\[UndeclaredError\] DELETE \/posts\/:postId -> 410 GONE/,
    );
  });
});

describe("mergeThrows", () => {
  const registry = new ModelRegistry();
  const models = manifestModels(registry, serializeModels(registry));
  const merge = (...sources: Array<RouteThrowsSchema | undefined>) =>
    mergeThrows(sources, "GET /x", models);

  it("returns undefined when nothing is declared, and a lone source as it is", () => {
    const throws = { 404: z.void() };
    expect(merge(undefined, undefined)).toBeUndefined();
    expect(merge(undefined, throws)).toEqual(throws);
  });

  it("lets a later source reword an entry that carries the same data", () => {
    expect(
      merge({ 404: z.void() }, { 404: { message: "No such post." } }),
    ).toEqual({ 404: { message: "No such post." } });
    const data = () => z.object({ id: z.string() });
    expect(
      merge(
        { 409: { TAKEN: { data: data() } } },
        { 409: { TAKEN: { data: data(), message: "Taken." } } },
      ),
    ).toMatchObject({ 409: { TAKEN: { message: "Taken." } } });
  });

  it.each<[string, RouteThrowsSchema, RouteThrowsSchema, RegExp]>([
    [
      "a status with different data",
      { 409: z.object({ id: z.string() }) },
      { 409: z.object({ id: z.number() }) },
      /^GET \/x: 409 is declared twice with different data/,
    ],
    [
      "a code with different data",
      { 409: { TAKEN: { data: z.object({ id: z.string() }) } } },
      { 409: { TAKEN: z.void() } },
      /^GET \/x: 409 TAKEN is declared twice with different data/,
    ],
    [
      "different issues",
      { 422: { issues: z.array(z.string()) } },
      { 422: { issues: z.array(z.number()) } },
      /^GET \/x: 422 is declared twice with different issues/,
    ],
  ])("refuses %s", (_label, first, second, message) => {
    expect(() => merge(first, second)).toThrow(message);
  });
});
