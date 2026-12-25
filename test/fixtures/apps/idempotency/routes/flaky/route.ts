import { z } from "pumice.js";
import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: true })
  .body(z.object({ fail: z.enum(["throw", "declared"]) }))
  .throws({ 402: z.void() })
  .handle((c) => {
    const run = ran(`POST /flaky ${c.body.fail}`);
    if (run === 1) {
      if (c.body.fail === "declared") throw 402;
      throw new Error("payment provider down");
    }
    return { run };
  });
