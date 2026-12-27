/**
 * Who a request is from, as the rate limiter's `"user"` scope and the
 * idempotency keys need it, read from what `AuthenticationPlugin` puts on
 * `c.auth` with its default `field`. The shape isn't trusted: an app's own auth
 * state can be anything, or missing.
 */
import type { Context } from "hono";

/** `value.a.b.c` for `path` `["a", "b", "c"]`, or `undefined` where one is missing. */
function readPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = Reflect.get(current, key);
  }
  return current;
}

/** The default `userId` of both plugins: `c.auth?.data?.user?.id`, as a string. */
export function defaultUserId(context: Context): string | undefined {
  const id = readPath(context, ["auth", "data", "user", "id"]);
  return id === undefined || id === null ? undefined : String(id);
}

/** Whether `c.auth.authenticated` is `true`. */
export function isAuthenticated(context: Context): boolean {
  return readPath(context, ["auth", "authenticated"]) === true;
}
