import { z } from "pumice.js";
import { server } from "../server.js";

// A stream isn't stored, so its key couldn't keep the promise. `.any()` takes writes too.
server
  .route()
  .any()
  .config({ idempotency: true })
  .stream({ token: z.string() })
  .handle(async function* () {
    yield await Promise.resolve({ event: "token" as const, data: "a" });
  });
