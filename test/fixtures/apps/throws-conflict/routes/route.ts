import { z } from "pumice.js";
import { server } from "../server.js";

const guard = server
  .procedure()
  .throws({ 403: { NOT_OWNER: z.void() } })
  .handle(() => undefined);

// 403 has codes in the procedure and none here.
server
  .route()
  .procedure(guard())
  .get()
  .throws({ 403: z.void() })
  .handle(() => "unreachable");
