import { server } from "../../server.js";

/** A plan whose limit is 0 admits nothing. */
server
  .route()
  .get()
  .config({
    ratelimit: {
      limit: (c) => (c.req.header("x-plan") === "banned" ? 0 : 5),
      timeframe: 60_000,
    },
  })
  .handle(() => "ok");
