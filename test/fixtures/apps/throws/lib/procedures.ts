import { z } from "pumice.js";
import { server } from "../server.js";

/** Fails in the way `postId` asks for. */
export const postProcedure = server
  .procedure()
  .params(z.object({ postId: z.string() }))
  .throws({
    404: { message: "No such post." },
    403: {
      NOT_OWNER: { message: "This isn't your post." },
      LOCKED: {
        message: "This post is locked.",
        data: z.object({ until: z.string() }),
      },
    },
  })
  .handle((c) => {
    switch (c.params.postId) {
      case "missing":
        throw c.error({ status: 404 });
      case "foreign":
        throw c.error({ status: 403, code: "NOT_OWNER" });
      case "locked":
        throw c.error({
          status: 403,
          code: "LOCKED",
          data: { until: "2027-01-01" },
        });
      case "bad-data":
        throw c.error({ status: 403, code: "LOCKED", data: {} } as never);
      case "undeclared-status":
        throw c.error({
          status: 410,
          code: "GONE",
          message: "Deleted.",
          data: { internal: true },
        } as never);
      case "undeclared-code":
        throw c.error({ status: 403, code: "OTHER" } as never);
    }
    return { post: { id: c.params.postId } };
  });

export const quotaProcedure = server
  .procedure()
  .throws({ 402: {}, 423: { FROZEN: {} } })
  .handle(() => undefined);
