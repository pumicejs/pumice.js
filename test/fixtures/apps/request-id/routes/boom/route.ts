import { server } from "../../server.js";

server
  .route()
  .get()
  .handle(() => {
    throw new Error("database down");
  });
