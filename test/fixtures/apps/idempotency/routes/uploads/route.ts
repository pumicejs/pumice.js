import { z } from "pumice.js";
import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: true })
  .file({})
  .body(z.object({ alt: z.string() }))
  .handle(async (c) => ({
    run: ran("POST /uploads"),
    alt: c.body.alt,
    text: await c.file.text(),
  }));
