import { AuthenticationPlugin, IdempotencyPlugin, Server } from "pumice.js";

/** How often each route's handler ran. */
export const runs: Record<string, number> = {};

export function ran(name: string): number {
  runs[name] = (runs[name] ?? 0) + 1;
  return runs[name];
}

export const server = new Server({ rootDir: import.meta.dirname })
  .use(
    AuthenticationPlugin<"auth", { user?: { id: string } }>({
      authenticator: (c) => {
        const token = c.req.header("authorization");
        if (token === undefined) {
          return { authenticated: false };
        }
        // An account without a user, which the plugin can't tell apart.
        return token === "account"
          ? { authenticated: true, data: {} }
          : { authenticated: true, data: { user: { id: token } } };
      },
    }),
  )
  .use(IdempotencyPlugin());
