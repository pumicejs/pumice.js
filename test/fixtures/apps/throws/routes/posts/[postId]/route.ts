import { z } from "pumice.js";
import { postProcedure, quotaProcedure } from "../../../lib/procedures.js";
import { server } from "../../../server.js";

server
  .route()
  .procedure(postProcedure())
  .procedure(quotaProcedure(), { applyOnMethods: ["delete"] })
  .patch()
  .throws({
    403: { READ_ONLY: { message: "Read-only mode." } },
    409: { TITLE_TAKEN: { data: z.object({ existingId: z.string() }) } },
  })
  .handle((c) => {
    if (c.procedures.post.id === "taken") {
      throw c.error({
        status: 409,
        code: "TITLE_TAKEN",
        data: { existingId: "7" },
      });
    }
    return c.procedures.post;
  })
  .delete()
  .handle(() => ({ deleted: true }));
