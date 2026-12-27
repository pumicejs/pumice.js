import { server } from "../../server.js";

server
  .route()
  .get()
  .handle(() => new Response("ok"));
