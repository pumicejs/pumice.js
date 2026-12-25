import { postProcedure } from "../../../lib/procedures.js";
import { server } from "../../../server.js";

// Declares no `.throws()` of its own, so its handler may throw any 4xx.
server
  .route()
  .procedure(postProcedure())
  .get()
  .handle((c) => {
    throw c.error({ status: 418, code: "TEAPOT", data: { kept: true } });
  });
