import { DocsPlugin, Server } from "pumice.js";

/** Docs groups whose parents loop, and a route with a tag nobody declared. */
export const server = new Server({ rootDir: import.meta.dirname }).use(
  DocsPlugin({
    tags: [{ name: "known" }],
    groups: [
      { name: "a", parent: "b", match: { pathPrefix: "/a" } },
      { name: "b", parent: "a", match: { pathPrefix: "/b" } },
      { name: "self", parent: "self", match: { pathPrefix: "/self" } },
    ],
  }),
);
