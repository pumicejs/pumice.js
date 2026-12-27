import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Server } from "pumice.js";
import { call, EMPTY_APP } from "./helpers.js";
import { server } from "./fixtures/apps/validation/server.js";

beforeAll(async () => {
  await server.load();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const post = (json: unknown) =>
  call(server, "/items", { method: "POST", json });

describe("request validation", () => {
  it("parses a valid JSON body and applies defaults", async () => {
    const res = await post({ name: "a" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      code: "SUCCESS",
      message: "OK",
      data: { name: "a", count: 1 },
    });
  });

  it("rejects an invalid body with VALIDATION_ERROR and the Zod issues", async () => {
    const res = await post({ name: "", count: 1.5 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
    expect(
      res.body.data.body.map((i: { path: string[] }) => i.path[0]),
    ).toEqual(["name", "count"]);
  });

  it("reports malformed JSON as invalid_body", async () => {
    const res = await call(server, "/items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{nope",
    });
    expect(res.status).toBe(400);
    expect(res.body.data.body[0]).toMatchObject({ code: "invalid_body" });
  });

  it("explains a double-encoded JSON body", async () => {
    const res = await call(server, "/items", {
      method: "POST",
      json: JSON.stringify({ name: "a" }),
    });
    expect(res.status).toBe(400);
    expect(res.body.data.body[0].message).toMatch(/JSON string instead/);
  });

  it("coerces query strings to the numbers and booleans the schema wants", async () => {
    const res = await call(server, "/search?q=x&page=2&exact=true&either=3");
    expect(res.body.data).toEqual({
      q: "x",
      page: 2,
      exact: true,
      either: "3",
    });
  });

  it("rejects a query that doesn't coerce", async () => {
    const res = await call(server, "/search?q=x&page=two");
    expect(res.status).toBe(400);
    expect(res.body.data.query[0].path).toEqual(["page"]);
  });

  it("coerces path params", async () => {
    const res = await call(server, "/typed/42/false");
    expect(res.body.data).toEqual({ n: 42, flag: false });
    expect((await call(server, "/typed/x/true")).status).toBe(400);
  });

  it("validates headers by their lower-case names", async () => {
    expect((await call(server, "/headers")).status).toBe(400);
    const res = await call(server, "/headers", {
      headers: { "X-Api-Key": "abcd" },
    });
    expect(res.body.data).toEqual({ key: "abcd" });
  });

  it("hands over every header when the route declares none", async () => {
    const res = await call(server, "/all-headers", {
      headers: { "X-Api-Key": "abcd", Accept: "text/plain" },
    });
    expect(res.body.data).toEqual({
      headers: { "x-api-key": "abcd", accept: "text/plain" },
      again: true,
    });
  });

  it("awaits async refinements and transforms in a body", async () => {
    const send = (name: string) =>
      call(server, "/async-body", {
        method: "POST",
        json: { owner: { name }, tags: ["a", "b"] },
      });
    expect((await send("free")).body.data).toEqual({
      owner: { name: "free" },
      tags: ["A", "B"],
    });

    const refused = await send("taken");
    expect(refused.status).toBe(400);
    expect(refused.body.data.body).toMatchObject([
      { path: ["owner", "name"], message: "Already taken" },
    ]);
  });

  it("awaits async refinements in params, query and headers", async () => {
    const send = (slug: string, q: string, tenant: string) =>
      call(server, `/async-parts/${slug}?q=${q}`, {
        headers: { "x-tenant": tenant },
      });
    expect((await send("a", "b", "c")).body.data).toEqual({
      slug: "a",
      q: "b",
      tenant: "c",
    });

    const refused = await send("unknown", "unknown", "unknown");
    expect(refused.status).toBe(400);
    expect(Object.keys(refused.body.data).sort()).toEqual([
      "headers",
      "params",
      "query",
    ]);
  });

  it.fails(
    "keeps every value of a repeated query key for an array schema (REVIEW §1.5)",
    async () => {
      const res = await call(server, "/pipe?tag=a&tag=b");
      expect(res.status).toBe(200);
      expect(res.body.data.tag).toEqual(["a", "b"]);
    },
  );

  it.fails(
    "doesn't coerce a value the schema's input wants as a string (REVIEW §1.5)",
    async () => {
      const res = await call(server, "/pipe?page=2");
      expect(res.status).toBe(200);
      expect(res.body.data.page).toBe(2);
    },
  );

  it.fails("refuses a JSON body sent as text/plain (REVIEW §2.3)", async () => {
    const res = await call(server, "/items", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ name: "csrf" }),
    });
    expect(res.status).toBe(415);
  });

  it("accepts an empty body when the body schema is optional (REVIEW §1.12)", async () => {
    const res = await call(server, "/optional-body", { method: "POST" });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ note: null });
  });
});

describe("responses", () => {
  it("wraps a plain return value in the success envelope", async () => {
    expect((await post({ name: "plain", count: 2 })).body.data).toEqual({
      name: "plain",
      count: 2,
    });
  });

  it("sends c.response() with its status", async () => {
    const res = await post({ name: "created" });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      code: "SUCCESS",
      message: "Created",
      data: { name: "created", count: 1 },
    });
  });

  it("passes a returned Response through untouched", async () => {
    const res = await post({ name: "raw" });
    expect(res.status).toBe(202);
    expect(res.body).toBe("raw body");
  });

  it("wraps c.json() payloads in the envelope too", async () => {
    expect((await call(server, "/via-json")).body).toEqual({
      code: "SUCCESS",
      message: "OK",
      data: { via: "json" },
    });
  });

  it("sends c.json()'s status and headers", async () => {
    const res = await call(server, "/via-json", { method: "POST" });
    expect(res.status).toBe(201);
    expect(res.headers.get("x-via")).toBe("json");
    expect(res.body).toEqual({
      code: "SUCCESS",
      message: "Created",
      data: { created: true },
    });
  });

  it("sends 204 and 205 without a body (P§2.2)", async () => {
    for (const [method, status] of [
      ["DELETE", 204],
      ["PUT", 205],
    ] as const) {
      const res = await call(server, "/no-content", { method });
      expect(res.status).toBe(status);
      expect(res.body).toBe("");
      expect(res.headers.get("content-type")).toBeNull();
    }
  });

  it("doesn't validate or strip the response against .response() — it is types and docs only (REVIEW §1.9)", async () => {
    const res = await call(server, "/leaky-response");
    expect(res.body.data).toEqual({ id: 1, passwordHash: "secret" });
  });
});

describe("thrown errors", () => {
  it("sends a declared status with its declared message", async () => {
    const res = await post({ name: "dup" });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      code: "API_ERROR",
      message: "An item with this name already exists",
    });
  });

  it("sends declared error data", async () => {
    const res = await post({ name: "reject" });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      code: "API_ERROR",
      message: "Rejected",
      data: { reason: "rate_limited" },
    });
  });

  it("answers error data that breaks the declared schema with a logged, generic 500 (P§2.5)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ name: "bad-data" });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "An error occurred in the handler.",
    });
    expect(log).toHaveBeenCalledWith(
      "[RouteError] POST /items -> 422 API_ERROR",
      expect.objectContaining({
        violation: "Its data doesn't match its .throws() declaration.",
        issues: [expect.objectContaining({ path: ["reason"] })],
      }),
    );
  });

  it("answers a thrown status outside 4xx and 5xx with a logged, generic 500 (P§2.5)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ name: "redirect" });
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("INTERNAL_ERROR");
    expect(log).toHaveBeenCalledWith(
      "[RouteError] POST /items -> 302 API_ERROR",
      expect.objectContaining({
        violation: "Only a 4xx status can be thrown.",
      }),
    );
  });

  it("answers a returned c.error() like a thrown one (P§2.1)", async () => {
    const handler = await call(server, "/returned-error");
    expect(handler.status).toBe(409);
    expect(handler.body).toEqual({
      code: "API_ERROR",
      message: "Already taken",
    });

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const procedure = await call(server, "/returned-error", {
      headers: { "x-deny": "procedure" },
    });
    expect(procedure.status).toBe(403);
    expect(procedure.body.code).toBe("DENIED");
  });

  it("resolves the message of a code-mapped status", async () => {
    const res = await post({ name: "owner" });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ code: "NOT_OWNER", message: "Not your item" });
  });

  it("sends a code-mapped status without its code as itself, and reports it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post({ name: "no-code" });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ code: "API_ERROR", message: "Forbidden" });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("turns a thrown Error into a generic 500 and logs it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ name: "crash" });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "An error occurred in the handler.",
    });
    expect(JSON.stringify(res.body)).not.toContain("database exploded");
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[RouteError\] POST \/items -> 500 INTERNAL_ERROR/,
      ),
      expect.objectContaining({ message: "database exploded" }),
    );
  });

  it("turns a thrown 5xx number into a generic 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ name: "unavailable" });
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("INTERNAL_ERROR");
  });

  it("sends an undeclared 4xx as itself instead of a 500 (REVIEW §1.6)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post({ name: "undeclared" });
    expect(res.status).toBe(404);
  });
});

describe("errors from the app's code outside its handler (P§2.3)", () => {
  it.each(["before", "after"])(
    "answers a plain Error from a middleware, thrown %s next(), with a logged 500",
    async (when) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const res = await call(server, "/crashing", {
        headers: { "x-crash": when },
      });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        code: "INTERNAL_ERROR",
        message: "An error occurred in a middleware.",
      });
      expect(log).toHaveBeenCalledWith(
        "[MiddlewareError] GET /crashing -> 500 INTERNAL_ERROR",
        expect.objectContaining({
          message: `middleware exploded ${when} next()`,
        }),
      );
    },
  );

  it("answers a request schema that throws with a logged 500, under a middleware or not", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const path of ["/throwing-schema", "/guarded/throwing-schema"]) {
      const res = await call(server, path, { method: "POST", json: { n: 1 } });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        code: "INTERNAL_ERROR",
        message: "An error occurred while validating the request.",
      });
    }
    expect(log.mock.calls.map(([line]) => line)).toEqual([
      expect.stringMatching(
        /^\[SchemaError\] POST \/throwing-schema -> 500 INTERNAL_ERROR/,
      ),
      expect.stringMatching(
        /^\[SchemaError\] POST \/guarded\/throwing-schema -> 500 INTERNAL_ERROR/,
      ),
    ]);
  });

  it("answers a result that can't be sent as JSON with a logged 500", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(server, "/bigint");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "An error occurred in the handler.",
    });
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^\[RouteError\] GET \/bigint -> 500/),
      expect.objectContaining({ name: "TypeError" }),
    );
  });

  it("answers an error outside every route with the envelope", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const crashing = new Server({ rootDir: EMPTY_APP }).use({
      apply: ({ app }) => {
        app.get("/crash", () => {
          throw new Error("plugin exploded");
        });
      },
    });
    const res = await call(crashing, "/crash");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: "INTERNAL_ERROR",
      message: "Internal Server Error",
    });
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^\[UnhandledError\] GET \/crash -> 500/),
      expect.objectContaining({ message: "plugin exploded" }),
    );
  });
});
