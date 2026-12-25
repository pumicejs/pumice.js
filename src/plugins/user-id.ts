import type { Context } from "hono";

/**
 * Default user ID extractor: reads `c.auth?.data?.user?.id` if present.
 */
export function defaultUserId(context: Context): string | undefined {
  const auth = (
    context as unknown as { auth?: { data?: { user?: { id?: unknown } } } }
  ).auth;
  const id = auth?.data?.user?.id;
  if (id === undefined || id === null) return undefined;
  return String(id);
}
