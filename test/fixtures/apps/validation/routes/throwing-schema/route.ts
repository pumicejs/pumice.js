import { ThrowingBody } from "../../lib/throwing-body.js";
import { server } from "../../server.js";

server
  .route()
  .post()
  .body(ThrowingBody)
  .handle((c) => c.body);
