import { server } from "../../server.js";

server
  .route()
  .get()
  .handle((c) => ({ headers: c.headers, again: c.headers === c.headers }));
