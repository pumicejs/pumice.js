import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: { required: true } })
  .handle(() => ({ run: ran("POST /required") }));
