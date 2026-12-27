import { z } from "pumice.js";

/** A body schema whose own code throws, rather than refusing the value. */
export const ThrowingBody = z.object({
  n: z.number().transform((): number => {
    throw new Error("schema exploded");
  }),
});
