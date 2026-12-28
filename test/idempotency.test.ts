import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryIdempotencyStore, type IdempotencyRecord } from "pumice.js";
import {
  hashMultipart,
  SLICE_BYTES,
} from "../src/plugins/idempotency/multipart.js";
import { call, type CallInit } from "./helpers.js";
import { runs, server } from "./fixtures/apps/idempotency/server.js";

beforeAll(async () => {
  await server.load();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

let keys = 0;
const newKey = () => `key-${++keys}`;

/** POSTs with an `Idempotency-Key`; every other header comes from `init`. */
function send(path: string, key: string, init: CallInit = {}) {
  return call(server, path, {
    method: "POST",
    ...init,
    headers: { ...init.headers, "idempotency-key": key },
  });
}

function upload(alt: string): FormData {
  const form = new FormData();
  form.append("alt", alt);
  form.append("file", new File(["hello"], "hello.txt"));
  return form;
}

describe("IdempotencyPlugin", () => {
  it("answers a repeat with the first response, without running again", async () => {
    const key = newKey();
    const first = await send("/orders", key, { json: { item: "tea" } });
    const again = await send("/orders", key, { json: { item: "tea" } });

    expect(first.status).toBe(201);
    expect(first.headers.get("idempotency-replayed")).toBeNull();
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(again.headers.get("x-order")).toBe(first.headers.get("x-order"));
    expect(again.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(again.headers.get("idempotency-replayed")).toBe("true");
    expect(runs["POST /orders"]).toBe(1);
  });

  it("runs for a new key, and for requests without one", async () => {
    const before = runs["POST /orders"] ?? 0;
    await send("/orders", newKey(), { json: { item: "tea" } });
    await send("/orders", newKey(), { json: { item: "tea" } });
    await call(server, "/orders", { method: "POST", json: { item: "tea" } });
    await call(server, "/orders", { method: "POST", json: { item: "tea" } });
    expect(runs["POST /orders"]).toBe(before + 4);
  });

  it("answers a repeat before the procedures, which may refuse it by now", async () => {
    const key = newKey();
    expect((await send("/orders/7", key)).body.data).toEqual({ run: 1 });
    expect((await send("/orders/7", key)).body.data).toEqual({ run: 1 });
    expect((await send("/orders/7", newKey())).status).toBe(409);
  });

  it("refuses a key that comes with another body, path or query", async () => {
    const key = newKey();
    await send("/orders", key, { json: { item: "tea" } });
    for (const [path, item] of [
      ["/orders", "coffee"],
      ["/orders/8", "tea"],
      ["/orders?gift=1", "tea"],
    ] as const) {
      const res = await send(path, key, { json: { item } });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
    }
  });

  it("keeps the keys of each user apart", async () => {
    const key = newKey();
    const as = (user: string) =>
      send("/orders", key, {
        json: { item: "tea" },
        headers: { authorization: user },
      });
    const ada = await as("ada");
    const bob = await as("bob");
    expect(bob.body.data.run).not.toBe(ada.body.data.run);
    expect((await as("ada")).body).toEqual(ada.body);
  });

  it("fails rather than share keys when it can't name the user", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const before = runs["POST /required"] ?? 0;
    const res = await send("/required", newKey(), {
      headers: { authorization: "account" },
    });
    expect(res.status).toBe(500);
    expect(res.body.code).toBe("INTERNAL_ERROR");
    expect(runs["POST /required"] ?? 0).toBe(before);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("[HookError] POST /required -> 500"),
      expect.objectContaining({ message: expect.stringMatching(/`userId`/) }),
    );
  });

  it("lets only one of two concurrent requests run", async () => {
    const before = runs["POST /orders"] ?? 0;
    const key = newKey();
    const results = await Promise.all([
      send("/orders", key, { json: { item: "tea" } }),
      send("/orders", key, { json: { item: "tea" } }),
    ]);
    const refused = results.find((res) => res.status !== 201);
    expect(refused?.status).toBe(409);
    expect(refused?.body.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    expect(refused?.headers.get("retry-after")).toBe("1");
    expect(runs["POST /orders"]).toBe(before + 1);
  });

  it("frees the key after an error, so a retry runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [fail, status] of [
      ["throw", 500],
      ["declared", 402],
    ] as const) {
      const key = newKey();
      expect((await send("/flaky", key, { json: { fail } })).status).toBe(
        status,
      );
      const retry = await send("/flaky", key, { json: { fail } });
      expect(retry.body.data).toEqual({ run: 2 });
    }
    const key = newKey();
    expect((await send("/orders", key, { json: {} })).status).toBe(400);
    expect((await send("/orders", key, { json: { item: "x" } })).status).toBe(
      201,
    );
  });

  it("recognizes a repeated upload, whose boundary differs", async () => {
    const key = newKey();
    const first = await send("/uploads", key, { body: upload("me") });
    const again = await send("/uploads", key, { body: upload("me") });
    expect(first.body.data).toEqual({ run: 1, alt: "me", text: "hello" });
    expect(again.body).toEqual(first.body);
    const other = await send("/uploads", key, { body: upload("you") });
    expect(other.status).toBe(422);
  });

  it("replays binary and empty bodies unchanged", async () => {
    const bytes = async (key: string) => {
      const res = await server.fetch(
        new Request("http://test.local/files", {
          method: "POST",
          headers: { "idempotency-key": key },
        }),
      );
      return [...new Uint8Array(await res.arrayBuffer())];
    };
    const key = newKey();
    expect(await bytes(key)).toEqual([0xff, 0x00, 0xfe, 1]);
    expect(await bytes(key)).toEqual([0xff, 0x00, 0xfe, 1]);

    const deletion = newKey();
    const remove = () => send("/files", deletion, { method: "DELETE" });
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(204);
    expect(runs["DELETE /files"]).toBe(1);
  });

  it("passes an event stream on without remembering it", async () => {
    const key = newKey();
    expect((await send("/stream", key)).body).toBe("data: 1\n\n");
    expect((await send("/stream", key)).body).toBe("data: 2\n\n");
  });

  it("runs the directory's guards for a repeat, and their changes to it", async () => {
    const key = newKey();
    const first = await send("/guarded", key);
    const again = await send("/guarded", key);
    expect(again.body).toEqual(first.body);
    expect(again.headers.get("x-guarded")).toBe("yes");
    const banned = await send("/guarded", key, {
      headers: { "x-banned": "1" },
    });
    expect(banned.status).toBe(403);
  });

  it("requires a key where the route says so, and a usable one", async () => {
    const missing = await call(server, "/required", { method: "POST" });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    for (const key of ["", "a b", "é", "a".repeat(256)]) {
      const res = await send("/required", key);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("IDEMPOTENCY_KEY_INVALID");
    }
    expect((await send("/required", newKey())).status).toBe(200);
  });

  it("ignores the header on reads and on routes that don't opt in", async () => {
    const key = newKey();
    const get = () => send("/orders", key, { method: "GET" });
    expect((await get()).body.data).toEqual({ run: 1 });
    expect((await get()).body.data).toEqual({ run: 2 });
    expect((await send("/plain", key)).body.data).toEqual({ run: 1 });
    expect((await send("/plain", key)).body.data).toEqual({ run: 2 });
  });

  it("forgets a response after a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const key = newKey();
    const order = () => send("/orders", key, { json: { item: "tea" } });
    const first = await order();
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 1);
    expect((await order()).body).toEqual(first.body);
    vi.advanceTimersByTime(1);
    expect((await order()).body.data.run).toBe(first.body.data.run + 1);
  });

  describe("with a store that fails", () => {
    const down = new Error("store down");

    it("doesn't run the request when it can't claim the key", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(
        InMemoryIdempotencyStore.prototype,
        "claim",
      ).mockRejectedValueOnce(down);
      const before = runs["POST /orders"];
      const res = await send("/orders", newKey(), { json: { item: "tea" } });
      expect(res.status).toBe(500);
      expect(res.body.code).toBe("INTERNAL_ERROR");
      expect(runs["POST /orders"]).toBe(before);
    });

    it("still answers a request it couldn't remember, and logs why", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(
        InMemoryIdempotencyStore.prototype,
        "complete",
      ).mockRejectedValueOnce(down);
      const res = await send("/orders", newKey(), { json: { item: "tea" } });
      expect(res.status).toBe(201);
      expect(error).toHaveBeenCalledWith(
        "[IdempotencyStoreError] POST /orders",
        down,
      );
    });
  });
});

describe("InMemoryIdempotencyStore", () => {
  const record = (attempt: string): IdempotencyRecord => ({
    fingerprint: "f",
    attempt,
  });
  const response = { status: 200, headers: [], body: "" };

  it("ignores an attempt that lost its key to a later one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = new InMemoryIdempotencyStore();
    await store.claim("k", record("first"), 1000);
    vi.advanceTimersByTime(1000);
    expect(await store.claim("k", record("second"), 1000)).toBeUndefined();

    await store.release("k", "first");
    await store.complete("k", { ...record("first"), response }, 1000);
    expect(await store.claim("k", record("third"), 1000)).toEqual(
      record("second"),
    );
  });

  it("sweeps out what has expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const store = new InMemoryIdempotencyStore();
    await store.claim("old", record("a"), 1000);
    vi.advanceTimersByTime(60_000);
    await store.claim("new", record("b"), 1000);
    expect([...store["entries"].keys()]).toEqual(["new"]);
  });
});

describe("the fingerprint of an upload", () => {
  const fingerprint = (body: Buffer) => {
    const hash = createHash("sha256");
    hashMultipart(hash, body);
    return hash.digest("hex");
  };

  /** Two parts, the first of `size` bytes, so its end can be put anywhere. */
  const uploadOf = (size: number, delimiter: string) =>
    Buffer.from(
      `${delimiter}\r\n\r\n${"\xff".repeat(size)}\r\n${delimiter}\r\n\r\nyou\r\n${delimiter}--\r\n`,
      "latin1",
    );

  // Stored fingerprints are compared with new ones, across versions too.
  it("is the hash of the body with `--` for every boundary", () => {
    const delimiter = "--boundary-1";
    for (let size = SLICE_BYTES - 40; size < SLICE_BYTES + 40; size++) {
      const body = uploadOf(size, delimiter);
      const text = body.toString("latin1").replaceAll(delimiter, "--");
      expect(fingerprint(body)).toBe(
        createHash("sha256").update(text, "latin1").digest("hex"),
      );
    }
  });

  it("doesn't depend on the boundary", () => {
    const size = 5 * SLICE_BYTES;
    expect(fingerprint(uploadOf(size, "--one"))).toBe(
      fingerprint(uploadOf(size, "--another-boundary")),
    );
    expect(fingerprint(uploadOf(size, "--one"))).not.toBe(
      fingerprint(uploadOf(size + 1, "--one")),
    );
  });

  it("is made without a copy of the body", () => {
    const body = uploadOf(50 * SLICE_BYTES, "--boundary");
    const toString = vi.spyOn(Buffer.prototype, "toString");
    fingerprint(body);
    const lengths = toString.mock.results.map(({ value }) => value.length);
    expect(Math.max(0, ...lengths)).toBeLessThan(2 * SLICE_BYTES);
  });

  it("takes few steps for a body full of boundaries", () => {
    const body = Buffer.alloc(16 * SLICE_BYTES, "--a");
    body.write("\r\n", 3);
    const hash = createHash("sha256");
    const update = vi.spyOn(hash, "update");
    hashMultipart(hash, body);
    expect(update.mock.calls.length).toBeLessThan(100);
  });
});
