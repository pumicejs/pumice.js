import { ran, server } from "../../server.js";

server
  .route()
  .post()
  .handle(() => ({ run: ran("POST /plain") }));
