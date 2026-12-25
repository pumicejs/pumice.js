import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: true })
  .handle(() => {
    const event = `data: ${ran("POST /stream")}\n\n`;
    return new Response(event, {
      headers: { "content-type": "text/event-stream" },
    });
  });
