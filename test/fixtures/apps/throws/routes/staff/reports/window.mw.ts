import { server } from "../../../server.js";

server
  .middleware()
  .throws({ 451: { message: "Reports are closed." } })
  .handle(async (c, next) => {
    const response = await next();
    if (c.req.header("x-fail") === "after-next") {
      throw c.error({ status: 451 });
    }
    return response;
  });
