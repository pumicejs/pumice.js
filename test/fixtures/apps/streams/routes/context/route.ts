import { z } from "pumice.js";
import { found, requestStore } from "../../request-store.js";
import { server } from "../../server.js";

const note = (step: string) =>
  found.push({ step, store: requestStore.getStore() });

server
  .route()
  .get()
  .query(z.object({ fail: z.coerce.boolean().default(false) }))
  .stream({ tick: z.number() })
  .handle(async function* (c) {
    try {
      note("start");
      yield { event: "tick", data: 1 };
      note("after the first event");
      yield { event: "tick", data: 2 };
      note("after the second event");
      if (c.query.fail) {
        throw new Error("late");
      }
    } finally {
      note("finally");
    }
  });
