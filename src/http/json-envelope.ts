/**
 * The JSON envelope every response of the framework uses: `code`, `message`
 * and `data` on success; `code`, `message` and optional `data` / `issues` on
 * error (`docs/concepts/response-envelope.md`).
 */
import {
  getStatusMessage,
  type ApiErrorIssue,
  type ThrownError,
} from "../errors/api.js";

/**
 * Canonical 2xx JSON body shape returned by the route runtime (`code` / `message` / `data`).
 */
export type ApiJsonSuccessBody = {
  code: string;
  message: string;
  data: unknown;
  issues?: ApiErrorIssue[];
};

/**
 * Canonical error JSON body shape (`code` / `message` / optional `data` / `issues`).
 */
export type ApiJsonErrorBody = {
  code: string;
  message: string;
  data?: unknown;
  issues?: unknown;
};

/**
 * The statuses whose responses have no body: the Fetch `Response` refuses
 * one for them, and HTTP clients don't read one.
 */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/** Whether a response with `status` is sent without a body (204, 205, 304). */
export function isNullBodyStatus(status: number): boolean {
  return NULL_BODY_STATUSES.has(status);
}

/**
 * Builds the success envelope object (no `Response` wrapper): `code`
 * defaults to `"SUCCESS"`, `message` to the status text, and `issues` is
 * left out when there are none.
 *
 * @example
 * ```ts
 * buildApiJsonSuccessBody({ id: 1 }, 201);
 * // { code: "SUCCESS", message: "Created", data: { id: 1 } }
 * ```
 */
export function buildApiJsonSuccessBody(
  data: unknown,
  status: number,
  code?: string,
  message?: string,
  issues?: ApiErrorIssue[],
): ApiJsonSuccessBody {
  return {
    code: code ?? "SUCCESS",
    message: message ?? getStatusMessage(status),
    data,
    ...(issues !== undefined && issues.length > 0 && { issues }),
  };
}

/**
 * The body of a JSON response, or none for a status that can't have one.
 * `headers` add to, or replace, the JSON content type.
 */
function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> | undefined,
): Response {
  if (isNullBodyStatus(status)) {
    return new Response(null, { status, ...(headers && { headers }) });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * JSON `Response` using the same 2xx envelope as file-system routes, for
 * plugin endpoints and anything else outside the route pipeline. A 204 or 205
 * is sent without a body.
 *
 * @example
 * ```ts
 * app.get("/health", () => createApiJsonSuccessResponse({ ok: true }));
 * ```
 */
export function createApiJsonSuccessResponse(
  data: unknown,
  init?: {
    status?: number;
    code?: string;
    message?: string;
    issues?: ApiErrorIssue[];
    headers?: Record<string, string>;
  },
): Response {
  const status = init?.status ?? 200;
  return jsonResponse(
    status,
    buildApiJsonSuccessBody(
      data,
      status,
      init?.code,
      init?.message,
      init?.issues,
    ),
    init?.headers,
  );
}

/**
 * JSON `Response` using the error envelope that routes send. `data` is left
 * out when it is `undefined`, and `issues` when they are `undefined` or an
 * empty list.
 *
 * @example
 * ```ts
 * return createApiJsonErrorResponse(403, {
 *   code: "FORBIDDEN",
 *   message: "Forbidden",
 * });
 * ```
 */
export function createApiJsonErrorResponse(
  status: number,
  envelope: {
    code: string;
    message: string;
    data?: unknown;
    issues?: unknown;
  },
  headers?: Record<string, string>,
): Response {
  const { code, message, data, issues } = envelope;
  const hasIssues =
    issues !== undefined && !(Array.isArray(issues) && issues.length === 0);
  const body: ApiJsonErrorBody = {
    code,
    message,
    ...(data !== undefined && { data }),
    ...(hasIssues && { issues }),
  };
  return jsonResponse(status, body, headers);
}

/**
 * The error envelope for what a route threw, after `normalizeThrown`: its
 * status, its headers, and `API_ERROR` for an error without a code.
 */
export function createThrownErrorResponse(error: ThrownError): Response {
  return createApiJsonErrorResponse(
    error.status,
    {
      code: error.code ?? "API_ERROR",
      message: error.message,
      data: error.data,
      issues: error.issues,
    },
    error.headers,
  );
}
