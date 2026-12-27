import { server } from "../../server.js";

server
  .route()
  .get()
  .handle((c) => c.json({ via: "json" }));

server
  .route()
  .post()
  .handle((c) => c.json({ created: true }, 201, { "x-via": "json" }));
