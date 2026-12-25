import { z } from "pumice.js";
import { server } from "../../server.js";

server
  .route()
  .get()
  .query(z.object({ count: z.coerce.number().default(2) }))
  .stream({ number: z.object({ value: z.number() }), done: z.void() })
  .handle(async function* (c) {
    for (let value = 1; value <= c.query.count; value += 1) {
      yield { event: "number", data: { value } };
    }
    yield { event: "done" };
  });
