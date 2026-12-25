import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .config({ idempotency: true })
  .handle(() => ({ run: ran("POST /guarded") }));
