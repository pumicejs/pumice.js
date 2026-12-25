import { server } from "../../../server.js";
import { quotaProcedure } from "../../../lib/procedures.js";

server
  .route()
  .procedure(quotaProcedure(), { applyOnMethods: ["post"] })
  // Declares no `.throws()` of its own, so its handler may throw any 4xx.
  .get()
  .handle((c) => {
    throw c.error({ status: 418, code: "TEAPOT", data: { kept: true } });
  })
  .post()
  .throws({
    403: {
      STAFF_ONLY: { message: "Only staff can file reports." },
      READ_ONLY: { message: "Read-only mode." },
    },
  })
  .handle(() => ({ filed: true }));
