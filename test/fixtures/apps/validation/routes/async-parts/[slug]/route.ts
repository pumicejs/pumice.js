import { z } from "pumice.js";
import { server } from "../../../server.js";

const isKnown = async (value: string) => value !== "unknown";

server
  .route()
  .params(z.object({ slug: z.string().refine(isKnown) }))
  .get()
  .query(z.object({ q: z.string().refine(isKnown) }))
  .headers(z.object({ "x-tenant": z.string().refine(isKnown) }))
  .handle((c) => ({
    slug: c.params.slug,
    q: c.query.q,
    tenant: c.headers["x-tenant"],
  }));
