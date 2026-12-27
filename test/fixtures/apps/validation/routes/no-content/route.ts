import { z } from "pumice.js";
import { server } from "../../server.js";

// Statuses whose responses can't carry a body.
server
  .route()
  .delete()
  .response({ 204: z.void() })
  .handle((c) => c.response({ status: 204, data: undefined }))
  .put()
  .response({ 205: z.void() })
  .handle((c) => c.json(undefined, 205));
