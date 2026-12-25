import { server } from "../../server.js";

server
  .route()
  .get()
  .handle((c) => {
    const id: string = c.requestId;
    return { id };
  });
