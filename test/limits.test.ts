import { request } from "node:http";
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { call, type CallInit } from "./helpers.js";
import { server } from "./fixtures/apps/limits/server.js";

beforeAll(async () => {
  await server.load();
});

const MiB = 1024 * 1024;
const jsonOfSize = (bytes: number) =>
  JSON.stringify({ text: "x".repeat(bytes - 11) });

/** A body without Content-Length, as a chunked upload arrives. */
function streamed(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
        controller.enqueue(bytes.subarray(offset, offset + 64 * 1024));
      }
      controller.close();
    },
  });
}

describe("body limit (REVIEW §2.2)", () => {
  it("accepts a JSON body under the 1 MiB default", async () => {
    const res = await call(server, "/json", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: jsonOfSize(MiB - 1024),
    });
    expect(res.status).toBe(200);
  });

  it("rejects a JSON body over the default by Content-Length, with the envelope", async () => {
    const body = jsonOfSize(2 * MiB);
    const res = await call(server, "/json", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(body.length),
      },
      body,
    });
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("rejects an oversized body that arrives without Content-Length", async () => {
    const res = await call(server, "/json", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: streamed(jsonOfSize(2 * MiB)),
      // Node's fetch needs `duplex` for a stream body; DOM's RequestInit lacks it.
      duplex: "half",
    } as CallInit);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("honours a per-route bodyLimit", async () => {
    const res = await call(server, "/tiny", {
      method: "POST",
      json: { text: "y".repeat(100) },
    });
    expect(res.status).toBe(413);
    expect(
      (await call(server, "/tiny", { method: "POST", json: { text: "ok" } }))
        .status,
    ).toBe(200);
  });

  it("raises the default for an upload route to its declared maxSize", async () => {
    const upload = (bytes: number) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array(bytes)], "a.bin"));
      return call(server, "/upload", { method: "POST", body: form });
    };
    expect((await upload(2 * MiB)).status).toBe(200);
    expect((await upload(4 * MiB)).status).toBe(413);
  });

  it("turns the limit off with bodyLimit: false", async () => {
    const res = await call(server, "/unlimited", {
      method: "POST",
      body: "z".repeat(2 * MiB),
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ length: 2 * MiB });
  });

  it("follows a server.config() made after the routes loaded, in the manifest too (P§2.10)", async () => {
    const send = () =>
      call(server, "/json", { method: "POST", json: { text: "hello" } });
    const statedLimit = () =>
      server.getClientManifest().routes.find(({ path }) => path === "/json")
        ?.methods.post?.effectiveConfig["bodyLimit"];
    expect((await send()).status).toBe(200);
    server.config({ routes: { bodyLimit: 5 } });
    try {
      expect((await send()).status).toBe(413);
      expect(statedLimit()).toBe(5);
    } finally {
      server.config({ routes: { bodyLimit: MiB } });
    }
    expect((await send()).status).toBe(200);
  });
});

describe("body limit over a socket", () => {
  let port: number;

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    ({ port } = await server.listen({ port: 0, hostname: "127.0.0.1" }));
  });

  afterAll(async () => {
    await server.close();
    vi.restoreAllMocks();
  });

  /** One POST; Node sends it chunked unless `headers` has a Content-Length. */
  function post(
    path: string,
    body: string,
    headers: Record<string, string | number> = {},
  ): Promise<{ status?: number; body: unknown }> {
    return new Promise((resolve, reject) => {
      const outgoing = request(
        { host: "127.0.0.1", port, path, method: "POST", agent: false },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => (text += chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode,
              body: JSON.parse(text),
            }),
          );
        },
      );
      outgoing.on("error", reject);
      for (const [name, value] of Object.entries(headers)) {
        outgoing.setHeader(name, value);
      }
      // Two writes, so Node can't work out a Content-Length by itself.
      outgoing.write(body.slice(0, 1));
      outgoing.end(body.slice(1));
    });
  }

  const sized = (body: string) => ({
    "content-length": Buffer.byteLength(body),
  });

  it("accepts a body within the limit, with and without Content-Length", async () => {
    const body = JSON.stringify({ text: "ok" });
    const expected = { status: 200, body: { data: { length: 2 } } };
    expect(await post("/json", body, sized(body))).toMatchObject(expected);
    expect(await post("/json", body)).toMatchObject(expected);
  });

  it("rejects a larger one, with and without Content-Length", async () => {
    const body = JSON.stringify({ text: "y".repeat(100) });
    const expected = { status: 413, body: { code: "PAYLOAD_TOO_LARGE" } };
    expect(await post("/tiny", body, sized(body))).toMatchObject(expected);
    expect(await post("/tiny", body)).toMatchObject(expected);
  });

  /**
   * The statuses of two requests on one connection, the second sent once the
   * first is answered. On a bare socket, because Node's client gives up a
   * connection that answers before the upload is through.
   */
  function statusesOnOneConnection(
    first: string,
    second: string,
  ): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let received = "";
      let isSecondSent = false;
      const statuses = () =>
        [...received.matchAll(/HTTP\/1\.1 (\d+)/g)].map(
          ([, status]) => status!,
        );
      socket.setEncoding("utf8");
      socket.on("error", reject);
      socket.on("close", () => resolve(statuses()));
      socket.on("data", (chunk: string) => {
        received += chunk;
        if (statuses().length === 2) {
          socket.destroy();
        } else if (!isSecondSent) {
          isSecondSent = true;
          socket.write(second);
        }
      });
      socket.write(first);
    });
  }

  const rawPost = (header: string, body: string) =>
    `POST /json HTTP/1.1\r\nHost: test.local\r\n${header}\r\n\r\n${body}`;
  const rawSized = (body: string) =>
    rawPost(`Content-Length: ${body.length}`, body);
  const rawChunked = (body: string) =>
    rawPost(
      "Transfer-Encoding: chunked",
      `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`,
    );

  it("answers the next request after refusing a body by its Content-Length", async () => {
    expect(
      await statusesOnOneConnection(
        rawSized(jsonOfSize(8 * MiB)),
        rawSized(JSON.stringify({ text: "ok" })),
      ),
    ).toEqual(["413", "200"]);
  });

  it.fails(
    "answers the next request after refusing a large chunked body (roadmap, Smaller ones)",
    async () => {
      expect(
        await statusesOnOneConnection(
          rawChunked(jsonOfSize(8 * MiB)),
          rawSized(JSON.stringify({ text: "ok" })),
        ),
      ).toEqual(["413", "200"]);
    },
  );

  it("treats a request without any body as an empty one", async () => {
    expect(await post("/json", "", { "content-length": 0 })).toMatchObject({
      status: 400,
      body: { code: "VALIDATION_ERROR" },
    });
  });
});
