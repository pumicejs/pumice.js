import { z } from "pumice.js";
import { server } from "../../../server.js";

/** Throws a declared 409 once `after` events are out. */
server
  .route()
  .params(z.object({ id: z.string() }))
  .get()
  .query(z.object({ after: z.coerce.number() }))
  .stream({ step: z.number() })
  .throws({
    409: {
      STOPPED: { data: z.object({ id: z.string() }), message: "Stopped." },
    },
  })
  .handle(async function* (c) {
    for (let step = 1; step <= c.query.after; step += 1) {
      yield { event: "step", data: step };
    }
    throw c.error({
      status: 409,
      code: "STOPPED",
      data: { id: c.params.id },
    });
  });
