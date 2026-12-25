import { server } from "../../server.js";

server
  .middleware()
  .throws({ 403: { LOCKED: {} } })
  .handle((c, next) => {
    if (c.req.header("x-key") !== "open") {
      throw c.error({ status: 403, code: "LOCKED" });
    }
    return next();
  });
