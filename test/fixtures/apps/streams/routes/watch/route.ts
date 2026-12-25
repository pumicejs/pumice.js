import { setTimeout as sleep } from "node:timers/promises";
import { z } from "pumice.js";
import { server } from "../../server.js";
import { watchers } from "../../watchers.js";

/** Never ends by itself. With `silent` it never gets to its first event. */
server
  .route()
  .get()
  .query(z.object({ silent: z.coerce.boolean().default(false) }))
  .stream({ started: z.void(), tick: z.number() })
  .handle(async function* (c) {
    watchers.running += 1;
    try {
      if (!c.query.silent) {
        yield { event: "started" };
      }
      const signal = watchers.ignoreSignal ? undefined : c.signal;
      await sleep(3_600_000, undefined, { signal, ref: false });
    } finally {
      watchers.running -= 1;
    }
  });
