import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestIdPlugin, Server } from "pumice.js";
import { call } from "./helpers.js";
import {
  logLines,
  seenByAuthenticator,
  server,
} from "./fixtures/apps/request-id/server.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-/;

beforeAll(async () => {
  await server.load();
});

beforeEach(() => {
  logLines.length = 0;
  seenByAuthenticator.length = 0;
});

const withId = (id: string) => ({ headers: { "x-request-id": id } });

describe("RequestIdPlugin", () => {
  it("gives each request its own ID, on the context and the response", async () => {
    const first = await call(server, "/echo");
    const second = await call(server, "/echo");
    expect(first.body.data.id).toMatch(UUID);
    expect(first.headers.get("x-request-id")).toBe(first.body.data.id);
    expect(second.body.data.id).not.toBe(first.body.data.id);
  });

  it("keeps the ID a request arrives with, for the authenticator too", async () => {
    const res = await call(server, "/echo", withId("gw_1.a-b"));
    expect(res.body.data.id).toBe("gw_1.a-b");
    expect(res.headers.get("x-request-id")).toBe("gw_1.a-b");
    expect(seenByAuthenticator).toEqual(["gw_1.a-b"]);
  });

  it.each(["", "a b", 'x" status=200', "é", "a".repeat(129)])(
    "replaces an unsafe incoming ID (%j)",
    async (id) => {
      const res = await call(server, "/echo", withId(id));
      expect(res.body.data.id).toMatch(UUID);
    },
  );

  it("marks 404s and 500s, and the log line of the error", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = await call(server, "/nowhere", withId("r-404"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("x-request-id")).toBe("r-404");

    const failed = await call(server, "/boom", withId("r-500"));
    expect(failed.status).toBe(500);
    expect(failed.headers.get("x-request-id")).toBe("r-500");
    expect(error).toHaveBeenCalledWith(
      "[RouteError] GET /boom -> 500 INTERNAL_ERROR request_id=r-500",
      expect.objectContaining({ message: "database down" }),
    );
    error.mockRestore();
  });

  it("ends both of the logger's lines", async () => {
    await call(server, "/echo", withId("r-log"));
    expect(logLines).toHaveLength(2);
    for (const line of logLines) {
      expect(line).toMatch(/ request_id=r-log$/);
    }
  });

  it("lets browsers on an allowed origin read it, next to other headers", async () => {
    const allowed = await call(server, "/echo", {
      headers: { origin: "https://app.example" },
    });
    expect(allowed.headers.get("access-control-expose-headers")).toBe(
      "x-total, x-request-id",
    );
    const other = await call(server, "/echo", {
      headers: { origin: "https://evil.example" },
    });
    expect(other.headers.get("access-control-expose-headers")).toBe("x-total");
  });

  it("can ignore incoming IDs and use another generator", async () => {
    const custom = new Server({
      rootDir: import.meta.dirname,
      basePath: "no-routes-here",
    }).use(RequestIdPlugin({ acceptIncoming: false, generate: () => "own" }));
    const res = await call(custom, "/", withId("theirs"));
    expect(res.headers.get("x-request-id")).toBe("own");
  });
});
