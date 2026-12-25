import { z } from "pumice.js";
import { server } from "../server.js";

export const userProcedure = server
  .procedure()
  .params(z.object({ userId: z.string() }))
  // Listed with the errors of every route that uses the procedure.
  .throws({ 404: { message: "No such user" } })
  .handle((c) => {
    if (c.params.userId === "missing") throw c.error({ status: 404 });
    return { userId: c.params.userId };
  });
