import { ThrowingBody } from "../../../lib/throwing-body.js";
import { server } from "../../../server.js";

// The same route as /throwing-schema, under a middleware.
server
  .route()
  .post()
  .body(ThrowingBody)
  .handle((c) => c.body);
