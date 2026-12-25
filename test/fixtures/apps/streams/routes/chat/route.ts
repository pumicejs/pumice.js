import { z } from "pumice.js";
import { server } from "../../server.js";

server
  .route()
  .post()
  .body(z.object({ prompt: z.string() }))
  .stream({ token: z.string() })
  .handle(async function* (c) {
    for (const token of c.body.prompt.split(" ")) {
      yield await Promise.resolve({ event: "token" as const, data: token });
    }
  });
