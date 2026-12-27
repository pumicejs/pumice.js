import { Hono, type Context } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  buildApiJsonSuccessBody,
  createApiJsonErrorResponse,
  createApiJsonSuccessResponse,
  InMemoryRatelimitStore,
  z,
} from "pumice.js";
import { filePathToUrlPath } from "../src/parser.js";
import { mergeRouteConfig } from "../src/config/routes.js";
import { RATELIMIT_ALGORITHMS } from "../src/plugins/ratelimit/algorithms.js";
import { ApiError, getStatusMessage } from "../src/errors/api.js";
import {
  enforceBodyLimit,
  MULTIPART_ALLOWANCE,
  resolveBodyLimit,
} from "../src/http/body-limit.js";
import { createRouteBuilder } from "../src/builders/route.js";
import { isCertainlySync, parseWithSchema } from "../src/schema/parse.js";
import { validateRouteRequest } from "../src/schema/request.js";
import { memoizeByObject } from "../src/utils/memoize.js";

/** Runs `use` with the context Hono makes for `request` on `/:n`. */
async function withContext<TResult>(
  request: Request,
  use: (context: Context) => Promise<TResult>,
): Promise<TResult> {
  let result: TResult | undefined;
  const app = new Hono().all("/:n", async (context) => {
    result = await use(context);
    return context.body(null);
  });
  await app.request(request);
  return result!;
}

describe("filePathToUrlPath", () => {
  it.each([
    ["routes/route.ts", "/"],
    ["routes/index.js", "/"],
    ["routes/users/route.ts", "/users"],
    ["routes/users/search.ts", "/users/search"],
    ["routes/users/[id]/route.ts", "/users/:id"],
    ["routes/users/[id].ts", "/users/:id"],
    ["routes/(admin)/settings/index.ts", "/settings"],
    ["routes\\win\\[x]\\route.ts", "/win/:x"],
  ])("%s → %s", (file, url) => {
    expect(filePathToUrlPath(file)).toBe(url);
  });

  it("honours a nested base path", () => {
    expect(
      filePathToUrlPath("src/api/v1/users/route.ts", { basePath: "api/v1" }),
    ).toBe("/users");
  });
});

describe("mergeRouteConfig", () => {
  it("merges plain objects deeply, replaces everything else, keeps the base for undefined", () => {
    const merged = mergeRouteConfig<Record<string, unknown>>(
      { auth: { required: true, roles: ["a"] }, limit: 1, keep: "x" },
      { auth: { roles: ["b"] }, limit: undefined, extra: true },
    );
    expect(merged).toEqual({
      auth: { required: true, roles: ["b"] },
      limit: 1,
      keep: "x",
      extra: true,
    });
  });
});

describe("resolveBodyLimit", () => {
  const MiB = 1024 * 1024;
  it("defaults to 1 MiB and honours an explicit value or false", () => {
    expect(resolveBodyLimit(undefined, undefined)).toBe(MiB);
    expect(
      resolveBodyLimit({ bodyLimit: 10 }, { file: { maxSize: 5 * MiB } }),
    ).toBe(10);
    expect(resolveBodyLimit({ bodyLimit: false }, undefined)).toBe(false);
  });
  it("raises the default to what declared uploads need", () => {
    expect(resolveBodyLimit({}, { file: { maxSize: 5 * MiB } })).toBe(
      5 * MiB + MULTIPART_ALLOWANCE,
    );
    expect(resolveBodyLimit({}, { files: { maxSize: MiB, maxCount: 3 } })).toBe(
      3 * MiB + MULTIPART_ALLOWANCE,
    );
    expect(
      resolveBodyLimit({}, { files: { totalMaxSize: 2 * MiB, maxSize: 9 } }),
    ).toBe(2 * MiB + MULTIPART_ALLOWANCE);
    expect(resolveBodyLimit({}, { file: { maxSize: 10 } })).toBe(MiB);
  });
});

describe("enforceBodyLimit", () => {
  // On Node, reading `request.body` builds a full `Request` (body-limit.ts).
  it.each<[string, RequestInit]>([
    ["a GET", {}],
    ["a HEAD", { method: "HEAD" }],
    [
      "a body with a Content-Length",
      { method: "POST", body: "12345", headers: { "content-length": "5" } },
    ],
  ])("decides %s without reading request.body", async (_, init) => {
    const request = new Request("http://test.local/1", init);
    const body = vi.fn();
    Object.defineProperty(request, "body", { get: body });
    expect(
      await withContext(request, (context) => enforceBodyLimit(context, 5)),
    ).toBeUndefined();
    expect(body).not.toHaveBeenCalled();
  });

  it("counts the bytes when Transfer-Encoding overrules the Content-Length", async () => {
    const request = new Request("http://test.local/1", {
      method: "POST",
      body: "123456",
      headers: { "content-length": "1", "transfer-encoding": "chunked" },
    });
    const response = await withContext(request, (context) =>
      enforceBodyLimit(context, 5),
    );
    expect(response?.status).toBe(413);
  });
});

describe("isCertainlySync", () => {
  type Tree = { name: string; children: Tree[] };
  const Tree: z.ZodType<Tree> = z.object({
    name: z.string(),
    get children() {
      return z.array(Tree);
    },
  });
  const AsyncTree = z.object({
    get child() {
      return AsyncTree.optional();
    },
    name: z.string().refine(async () => true),
  });

  it.each<[string, z.ZodType]>([
    ["formats, bounds and trimming", z.email().trim().toLowerCase().max(80)],
    ["numbers", z.coerce.number().int().min(1).multipleOf(5)],
    ["dates and bigints", z.tuple([z.date().min(0), z.bigint().positive()])],
    [
      "nested objects",
      z.strictObject({ a: z.object({ b: z.array(z.string()).min(1) }) }),
    ],
    [
      "wrappers",
      z.string().nullable().default("a").catch("b").readonly().optional(),
    ],
    [
      "unions and intersections",
      z.union([z.object({ a: z.enum(["x"]) }), z.literal(1)]).and(z.any()),
    ],
    [
      "discriminated unions",
      z.discriminatedUnion("t", [
        z.object({ t: z.literal("a") }),
        z.object({ t: z.literal("b"), n: z.int() }),
      ]),
    ],
    ["collections", z.map(z.string(), z.set(z.record(z.string(), z.null())))],
    ["a pipe between sync schemas", z.string().pipe(z.coerce.number())],
    ["a schema that contains itself", Tree],
  ])("is true for %s", (_, schema) => {
    expect(isCertainlySync(schema)).toBe(true);
  });

  const refined = z.string().refine(() => true);
  it.each<[string, z.ZodType]>([
    ["refine", refined],
    ["superRefine", z.string().superRefine(() => {})],
    ["check", z.string().check(() => {})],
    ["transform", z.string().transform((value) => value)],
    ["preprocess", z.preprocess((value) => value, z.string())],
    ["custom", z.custom<string>(() => true)],
    ["instanceof", z.instanceof(Date)],
    ["lazy", z.lazy(() => z.string())],
    ["promise", z.promise(z.string())],
    [
      "codec",
      z.codec(z.string(), z.number(), { decode: Number, encode: String }),
    ],
    ["property", z.string().check(z.property("length", z.number()))],
    ["an object value", z.object({ a: z.object({ b: refined }) })],
    ["a catchall", z.object({}).catchall(refined)],
    ["an array item", z.array(refined)],
    ["a tuple item", z.tuple([z.string(), refined])],
    ["a tuple's rest", z.tuple([z.string()], refined)],
    ["a record key", z.record(refined, z.string())],
    ["a map value", z.map(z.string(), refined)],
    ["a set item", z.set(refined)],
    ["a union option", z.union([z.number(), refined])],
    ["an intersection side", z.intersection(z.string(), refined)],
    ["a wrapped schema", refined.nullable().default("a").optional()],
    ["the end of a pipe", z.string().pipe(refined)],
    ["a schema that contains itself", AsyncTree],
  ])("is false for a function of the app's in: %s", (_, schema) => {
    expect(isCertainlySync(schema)).toBe(false);
  });
});

describe("parseWithSchema", () => {
  it("parses in sync mode only when nothing can be async", async () => {
    const sync = z.object({ a: z.string() });
    const async = z.object({ a: z.string().refine(async (a) => a !== "no") });
    const syncParse = vi.spyOn(sync, "safeParse");
    const asyncParse = vi.spyOn(async, "safeParseAsync");

    expect(await parseWithSchema(sync, { a: "x" })).toMatchObject({
      success: true,
      data: { a: "x" },
    });
    expect((await parseWithSchema(sync, {})).success).toBe(false);
    expect((await parseWithSchema(async, { a: "yes" })).success).toBe(true);
    expect((await parseWithSchema(async, { a: "no" })).success).toBe(false);
    expect(syncParse).toHaveBeenCalledTimes(2);
    expect(asyncParse).toHaveBeenCalledTimes(2);
  });
});

describe("validateRouteRequest", () => {
  it("converts a schema to JSON Schema once, not per request", async () => {
    const params = z.object({ n: z.number() });
    const query = z.object({ page: z.number().optional() });
    const conversions = [params, query].map((schema) =>
      vi.spyOn(schema._zod, "processJSONSchema"),
    );
    for (const [url, data] of [
      ["http://test.local/1?page=2", { params: { n: 1 }, query: { page: 2 } }],
      ["http://test.local/3", { params: { n: 3 }, query: {} }],
    ] as const) {
      expect(
        await withContext(new Request(url), (context) =>
          validateRouteRequest(context, { query }, params),
        ),
      ).toMatchObject({ ok: true, data });
    }
    for (const conversion of conversions) {
      expect(conversion).toHaveBeenCalledTimes(1);
    }
  });
});

describe("memoizeByObject", () => {
  it("computes once per object, falsy results included, and again after a throw", () => {
    const compute = vi.fn((key: { value: number }) => {
      if (key.value < 0) {
        throw new Error("negative");
      }
      return key.value > 0;
    });
    const memoized = memoizeByObject(compute);
    const zero = { value: 0 };
    expect([memoized(zero), memoized(zero)]).toEqual([false, false]);
    expect(memoized({ value: 0 })).toBe(false);
    expect(compute).toHaveBeenCalledTimes(2);

    const negative = { value: -1 };
    expect(() => memoized(negative)).toThrow("negative");
    expect(() => memoized(negative)).toThrow("negative");
    expect(compute).toHaveBeenCalledTimes(4);
  });
});

describe("ratelimit algorithms", () => {
  const base = { limit: 2, timeframeMs: 1000, cost: 1, consume: true };
  type Record = Parameters<
    (typeof RATELIMIT_ALGORITHMS)["fixed-window"]["evaluate"]
  >[0]["record"];

  function run(
    name: keyof typeof RATELIMIT_ALGORITHMS,
    times: number[],
    extra = {},
  ) {
    let record: Record = undefined;
    return times.map((now) => {
      const result = RATELIMIT_ALGORITHMS[name].evaluate({
        ...base,
        ...extra,
        record,
        now,
      });
      record = result.newRecord;
      return result.allowed;
    });
  }

  it("fixed window resets at the window boundary", () => {
    expect(run("fixed-window", [0, 10, 20, 1001])).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });

  it("sliding window counts requests within the trailing window", () => {
    expect(run("sliding-window", [0, 10, 20])).toEqual([true, true, false]);
    expect(run("sliding-window", [0, 10, 2100])).toEqual([true, true, true]);
  });

  it("token bucket allows the burst, then refills over time", () => {
    expect(run("token-bucket", [0, 0, 0, 0], { burst: 3 })).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(run("token-bucket", [0, 0, 0, 2000], { burst: 3 }).at(-1)).toBe(
      true,
    );
  });

  it("leaky bucket drains over time", () => {
    expect(run("leaky-bucket", [0, 0, 0, 1000])).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });
});

describe("InMemoryRatelimitStore", () => {
  it("forgets records after they expire, unless blocked", async () => {
    const store = new InMemoryRatelimitStore();
    const past = Date.now() - 1;
    await store.set("a", { data: 1, expiresAt: past });
    await store.set("b", {
      data: 1,
      expiresAt: past,
      blockedUntil: Date.now() + 60_000,
    });
    expect(await store.get("a")).toBeUndefined();
    expect(await store.get("b")).toMatchObject({ data: 1 });
    await store.delete("b");
    expect(await store.get("b")).toBeUndefined();
  });
});

describe("errors and envelopes", () => {
  it("builds ApiError from a status or an init object, with issues", () => {
    const error = new ApiError({
      status: 404,
      code: "USER_NOT_FOUND",
    }).addIssue({
      message: "no such id",
      path: ["params", "id"],
    });
    expect(error).toMatchObject({
      status: 404,
      code: "USER_NOT_FOUND",
      message: "Not Found",
    });
    expect(error.issues).toHaveLength(1);
    expect(new ApiError(418).message).toBe("I'm a Teapot");
    expect(getStatusMessage(799)).toBe("799");
  });

  it("builds the success and error envelopes", async () => {
    expect(buildApiJsonSuccessBody({ a: 1 }, 201)).toEqual({
      code: "SUCCESS",
      message: "Created",
      data: { a: 1 },
    });
    const ok = createApiJsonSuccessResponse([1], {
      status: 202,
      headers: { "x-a": "1" },
    });
    expect(ok.status).toBe(202);
    expect(ok.headers.get("x-a")).toBe("1");
    expect(await ok.json()).toEqual({
      code: "SUCCESS",
      message: "Accepted",
      data: [1],
    });
    const error = createApiJsonErrorResponse(400, {
      code: "BAD",
      message: "Bad",
      issues: [],
    });
    expect(await error.json()).toEqual({ code: "BAD", message: "Bad" });
  });
});

describe("route builder chain", () => {
  const builder = () => createRouteBuilder(() => "/x");

  it("refuses a body or file on GET at runtime too", () => {
    expect(() =>
      (builder().get() as unknown as { schema(s: object): unknown }).schema({
        body: {} as never,
      }),
    ).toThrow("GET routes cannot define a request body schema.");
  });

  // The stage types refuse these chains, so each test erases them the way a
  // JavaScript caller would.
  type LooseUploads = {
    file(config: object): LooseUploads;
    files(config: object): LooseUploads;
    schema(patch: object): LooseUploads;
  };
  const post = () => builder().post() as unknown as LooseUploads;

  it("refuses file and files on one route", () => {
    expect(() => post().file({}).files({})).toThrow(/choose one/);
    expect(() => post().files({}).file({})).toThrow(/choose one/);
  });

  it("refuses file and files on one route across .schema() calls", () => {
    expect(() => post().file({}).schema({ files: {} })).toThrow(/choose one/);
    expect(() => post().files({}).schema({ file: {} })).toThrow(/choose one/);
    expect(() => post().schema({ file: {} }).files({})).toThrow(/choose one/);
  });

  it("requires an HTTP method before describe() and handle()", () => {
    expect(() =>
      (builder() as unknown as { describe(d: string): unknown }).describe("x"),
    ).toThrow(/call an HTTP method before \.describe/);
  });

  it("requires handle() before the next method", () => {
    const chain = builder().get() as unknown as { post(): unknown };
    expect(() => chain.post()).toThrow(/must be followed by \.handle/);
  });
});
