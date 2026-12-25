import { z } from "pumice.js";
import { ran, server } from "../../../server.js";

const paid = new Set<string>();

/** Refuses an order that is paid, as the retry of a payment would find it. */
const unpaidOrder = server
  .procedure()
  .params(z.object({ id: z.string() }))
  .throws({ 409: z.void() })
  .handle((c) => {
    if (paid.has(c.params.id)) throw 409;
    return { order: { id: c.params.id } };
  });

server
  .route()
  .procedure(unpaidOrder())
  .post()
  .config({ idempotency: true })
  .handle((c) => {
    paid.add(c.procedures.order.id);
    return { run: ran("POST /orders/:id") };
  });
