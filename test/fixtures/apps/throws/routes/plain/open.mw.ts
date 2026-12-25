import { server } from "../../server.js";

// Declares no `.throws()`, so on a route without one it may throw any 4xx.
server.middleware().handle((c, next) => {
  if (c.req.header("x-fail") === "open") {
    throw c.error({ status: 409, code: "ANY_4XX", data: { kept: true } });
  }
  return next();
});
