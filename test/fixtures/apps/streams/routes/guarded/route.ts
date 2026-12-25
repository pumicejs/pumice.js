import { z } from "pumice.js";
import { server } from "../../server.js";

async function* letters(): AsyncGenerator<{ event: "letter"; data: string }> {
  yield await Promise.resolve({ event: "letter", data: "a\nb" });
}

/** An async handler that returns its stream instead of being one. */
server
  .route()
  .get()
  .stream({ letter: z.string() })
  .handle(async () => {
    await Promise.resolve();
    return letters();
  });
