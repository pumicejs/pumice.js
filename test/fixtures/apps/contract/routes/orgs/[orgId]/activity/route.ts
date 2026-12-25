import { z } from "pumice.js";
import { Board } from "../../../../lib/schemas.js";
import { server } from "../../../../server.js";

/** A stream with a model, a plain object and an event without data. */
server
  .route()
  .params(z.object({ orgId: z.string() }))
  .get()
  .describe("Follow an organization's boards")
  .stream({
    boardAdded: Board,
    boardRemoved: z.object({ id: z.number() }),
    idle: z.void(),
  })
  .throws({ 404: { NO_ORG: { message: "No such organization." } } })
  .handle(async function* () {
    yield await Promise.resolve({ event: "idle" as const });
  });
