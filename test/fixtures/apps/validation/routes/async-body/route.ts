import { z } from "pumice.js";
import { server } from "../../server.js";

const isFree = async (name: string) => name !== "taken";

server
  .route()
  .post()
  .body(
    z.object({
      owner: z.object({
        name: z.string().refine(isFree, { message: "Already taken" }),
      }),
      tags: z.array(z.string().transform(async (tag) => tag.toUpperCase())),
    }),
  )
  .handle((c) => c.body);
