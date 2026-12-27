import type { Context, Hono } from "hono";
import {
  createApiJsonErrorResponse,
  createApiJsonSuccessResponse,
} from "../http/json-envelope.js";
import type { ClientManifestGenerationAccess } from "../types/client-generation.js";

/**
 * Decides whether a request may read a manifest. `DocsManifestAccess` and
 * `ClientManifestGenerationAccess` are the same shape.
 */
export type ManifestAuthenticator = (
  context: Context,
) => ClientManifestGenerationAccess | Promise<ClientManifestGenerationAccess>;

/** How {@link serveManifest} serves one manifest. */
export type ManifestEndpoint = {
  /** Where: `GET <path>`. */
  path: string;
  /** Who may read it; everyone when `undefined`. */
  authenticator: ManifestAuthenticator | undefined;
  /** The message of the refusal when `authenticator` gives none. */
  deniedMessage: string;
  /** The manifest, built for each request that is allowed. */
  build: () => unknown;
};

/**
 * Serves a manifest at `GET <path>` in the success envelope. A request its
 * `authenticator` refuses gets the error envelope: 403 `FORBIDDEN` unless the
 * refusal names another status, code or message.
 *
 * The route is a plain Hono route: no route hook (authentication, rate
 * limits) applies to it, only app-level middleware.
 */
export function serveManifest(app: Hono, endpoint: ManifestEndpoint): void {
  app.get(endpoint.path, async (context) => {
    if (endpoint.authenticator) {
      const access = await endpoint.authenticator(context);
      if (!access.allow) {
        return createApiJsonErrorResponse(access.status ?? 403, {
          code: access.code ?? "FORBIDDEN",
          message: access.message ?? endpoint.deniedMessage,
        });
      }
    }
    return createApiJsonSuccessResponse(endpoint.build());
  });
}
