import { createApiJsonErrorResponse, RatelimitPlugin, Server } from "pumice.js";

/**
 * Rate limiting behind one trusted reverse proxy, with another default
 * algorithm and a custom 429 that shows the bucket's key.
 */
export const server = new Server({ rootDir: import.meta.dirname })
  .use(
    RatelimitPlugin({
      trustProxy: 1,
      defaultAlgorithm: "sliding-window",
      onLimitReached: (_c, info) =>
        createApiJsonErrorResponse(429, {
          code: "SLOW_DOWN",
          message: `Retry in ${Math.ceil(info.retryAfterMs / 1000)}s.`,
          data: { key: info.key },
        }),
    }),
  )
  .config({ routes: { ratelimit: { limit: 1, timeframe: 60_000 } } });
