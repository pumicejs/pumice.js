/**
 * The server the type tests declare their routes, procedures and middlewares
 * on: authentication required by default, as most apps set it up.
 *
 * Nothing here loads routes. The tests put every `server.route()` call inside
 * a function that is never called, so only the compiler sees it.
 */
import {
  AuthenticationPlugin,
  RatelimitPlugin,
  ServerBuilder,
  z,
} from "pumice.js";

export type User = { id: number; name: string; role: "user" | "admin" };

export const authPlugin = AuthenticationPlugin<"auth", { user: User }>({
  authenticator: () => ({ authenticated: false }),
});

export const server = new ServerBuilder()
  .use(authPlugin)
  .use(RatelimitPlugin())
  .config({ routes: { authentication: { required: true } } })
  .build();

export const UserSchema = z.object({
  id: z.number(),
  name: z.string(),
  role: z.enum(["user", "admin"]),
});

export const CreatedSchema = z.object({
  id: z.number(),
  created: z.literal(true),
});
