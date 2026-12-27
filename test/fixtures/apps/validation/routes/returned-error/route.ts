import { server } from "../../server.js";

/** Returns its error instead of throwing it when `x-deny` names it. */
const guard = server
  .procedure()
  .handle((c) =>
    c.req.header("x-deny") === "procedure"
      ? c.error({ status: 403, code: "DENIED" })
      : { allowed: true as const },
  );

server
  .route()
  .procedure(guard())
  .get()
  .throws({ 409: { message: "Already taken" } })
  .handle((c) => c.error({ status: 409 }));
