import { server } from "../../server.js";

server
  .route()
  .get()
  .config({ docs: { tags: ["known", "typo"] } })
  .handle(() => "ok");
