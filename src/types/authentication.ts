/**
 * Authentication policy for a route.
 *
 * - `required: true` means authenticated requests only (protected route)
 * - `required: false` means authentication is optional (public route)
 */
export type RouteAuthenticationConfig = {
  /**
   * Whether authentication is required for the route.
   *
   * Leave undefined to inherit from server/route defaults.
   */
  required?: boolean;
};

/** Route config key registered by {@link AuthenticationPlugin}. */
export type AuthenticationRouteConfigExtension = {
  authentication?: RouteAuthenticationConfig;
};

/**
 * Whether a route's effective config requires an authenticated request;
 * routes that don't say are public.
 */
export function isAuthenticationRequired(
  config: AuthenticationRouteConfigExtension | undefined,
): boolean {
  return config?.authentication?.required ?? false;
}
