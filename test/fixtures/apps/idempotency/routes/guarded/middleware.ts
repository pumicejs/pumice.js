import { z } from "pumice.js";
import { server } from "../../server.js";

server
  .middleware()
  .throws({ 403: z.void() })
  .handle(async (c, next) => {
    if (c.req.header("x-banned")) throw 403;
    const response = await next();
    response.headers.set("x-guarded", "yes");
    return response;
  });
