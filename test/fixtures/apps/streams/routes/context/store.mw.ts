import { requestStore } from "../../request-store.js";
import { server } from "../../server.js";

server.middleware().handle((_c, next) => requestStore.run("request", next));
