import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DocsManifestGroup } from "pumice.js";
import { call } from "./helpers.js";
import { server } from "./fixtures/apps/docs/server.js";

beforeAll(async () => {
  await server.load();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Each group as `name: route paths`, children indented under it. */
function outline(groups: DocsManifestGroup[], depth = 0): string[] {
  return groups.flatMap((group) => [
    `${"  ".repeat(depth)}${group.name}: ${group.routes.map((route) => route.path).join(", ")}`,
    ...outline(group.children, depth + 1),
  ]);
}

describe("DocsPlugin", () => {
  it("warns about each unknown reference once, not on every request", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await call(server, "/@docs");
    await call(server, "/@docs");
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      '[DocsPlugin] Route GET /tagged references unknown tag "typo".',
      '[DocsPlugin] Group "b" would be its own ancestor through its parent "a". Treating as top-level.',
      '[DocsPlugin] Group "self" would be its own ancestor through its parent "self". Treating as top-level.',
    ]);
  });

  it("keeps groups whose parents loop, cutting the loop where it closes", async () => {
    const res = await call(server, "/@docs");
    expect(outline(res.body.data.groups)).toEqual([
      "b: /b",
      "  a: /a",
      "self: /self",
      "__auto:tagged: /tagged",
    ]);
  });

  it("drops an unknown tag and keeps the known ones", async () => {
    const res = await call(server, "/@docs");
    const tagged = res.body.data.groups.at(-1).routes[0];
    expect(tagged.tags).toEqual(["known"]);
  });
});
