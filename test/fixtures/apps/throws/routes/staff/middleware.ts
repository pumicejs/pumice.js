import { z } from "pumice.js";
import { server } from "../../server.js";

/** Fails in the way the `x-fail` header asks for. */
server
  .middleware()
  .describe("Staff only")
  .throws({
    403: {
      STAFF_ONLY: { message: "Staff only." },
      SUSPENDED: {
        message: "Your account is suspended.",
        data: z.object({ until: z.string() }),
      },
    },
  })
  .handle((c, next) => {
    switch (c.req.header("x-fail")) {
      case "staff-only":
        throw c.error({ status: 403, code: "STAFF_ONLY" });
      case "suspended":
        throw c.error({
          status: 403,
          code: "SUSPENDED",
          data: { until: "2027-01-01" },
        });
      case "returned":
        // The types refuse this; plain JavaScript doesn't.
        return c.error({ status: 403, code: "STAFF_ONLY" }) as never;
      case "bad-data":
        throw c.error({ status: 403, code: "SUSPENDED", data: {} } as never);
      case "undeclared":
        throw c.error({
          status: 410,
          code: "GONE",
          data: { internal: true },
        } as never);
    }
    return next();
  });
