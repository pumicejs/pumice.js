import { server } from "../../server.js";

// JSON has no BigInt, so this can't be sent.
server
  .route()
  .get()
  .handle(() => ({ n: 1n }));
