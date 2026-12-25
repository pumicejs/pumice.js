import { server } from "../../server.js";
import { z } from "pumice.js";

const HOW: Record<string, () => unknown> = {
  // A bug in the handler, before and after its first event.
  early: async function* () {
    await Promise.reject(new Error("db password: hunter2"));
    yield { event: "ok", data: 1 };
  },
  late: async function* () {
    yield { event: "ok", data: 1 };
    await Promise.reject(new Error("db password: hunter2"));
  },
  // What plain JavaScript can get wrong and the types refuse.
  undeclared: async function* () {
    yield { event: "ok", data: 1 };
    yield await Promise.resolve({ event: "nope\ndata: 2", data: 1 });
  },
  "no-iterable": () => ({ ok: true }),
};

server
  .route()
  .get()
  .query(z.object({ how: z.string() }))
  .stream({ ok: z.number() })
  .handle(
    (c) => HOW[c.query.how]!() as AsyncIterable<{ event: "ok"; data: number }>,
  );
