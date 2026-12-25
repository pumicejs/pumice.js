import { ClientGenerationPlugin, RequestIdPlugin, Server } from "pumice.js";

export const server = new Server({ rootDir: import.meta.dirname })
  .use(RequestIdPlugin())
  .use(ClientGenerationPlugin());
