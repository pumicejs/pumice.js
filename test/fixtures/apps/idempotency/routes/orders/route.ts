import { z } from "pumice.js";
import { ran, server } from "../../server.js";

server
  .route()
  .config({ idempotency: true })

  .get()
  .handle(() => ({ run: ran("GET /orders") }))

  .post()
  .body(z.object({ item: z.string() }))
  .response({ 201: z.object({ run: z.number(), item: z.string() }) })
  .handle((c) => {
    const run = ran("POST /orders");
    c.header("set-cookie", "a=1", { append: true });
    c.header("set-cookie", "b=2", { append: true });
    return c.response({
      status: 201,
      data: { run, item: c.body.item },
      headers: { "x-order": String(run) },
    });
  });
