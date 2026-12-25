import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: true })
  .handle(() => {
    // Not valid UTF-8, so a store that kept text would corrupt it.
    const bytes = new Uint8Array([0xff, 0x00, 0xfe, ran("POST /files")]);
    return new Response(bytes, { headers: { "content-type": "image/x-raw" } });
  })

  .delete()
  .config({ idempotency: true })
  .handle(() => {
    ran("DELETE /files");
    return new Response(null, { status: 204 });
  });
