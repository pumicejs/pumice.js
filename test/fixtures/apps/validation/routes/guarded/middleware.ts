import { server } from "../../server.js";

server
  .middleware()
  .describe("Lets everything through")
  .handle((_c, next) => next());
