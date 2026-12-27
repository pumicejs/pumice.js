import { server } from "../../server.js";

/** Numbers a broken config or a buggy callback can produce. */
server
  .route()
  .get()
  .config({
    ratelimit: {
      limit: (c) => Number(c.req.header("x-limit") ?? "5"),
      timeframe: (c) => Number(c.req.header("x-timeframe") ?? "60000"),
      cost: (c) => Number(c.req.header("x-cost") ?? "1"),
    },
  })
  .handle(() => "ok");
