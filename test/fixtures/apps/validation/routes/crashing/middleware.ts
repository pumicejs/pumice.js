import { server } from "../../server.js";

server
  .middleware()
  .describe("Throws before or after the rest of the chain, as asked")
  .handle(async (c, next) => {
    if (c.req.header("x-crash") === "before") {
      throw new Error("middleware exploded before next()");
    }
    await next();
    if (c.req.header("x-crash") === "after") {
      throw new Error("middleware exploded after next()");
    }
  });
