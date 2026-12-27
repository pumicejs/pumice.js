import { STATUS_CODES } from "node:http";

/**
 * A single issue entry for `ApiError.issues`.
 *
 * Think of this as a sub-error item you can attach for validation-style feedback.
 */
export type ApiErrorIssue = {
  /**
   * Optional object path that points to the failing value.
   * Example: `["body", "email"]`
   */
  path?: Array<string | number>;
  /**
   * Optional machine-readable issue code.
   */
  code?: string;
  /**
   * Human-readable issue message.
   */
  message: string;
  /**
   * Optional additional metadata for clients.
   */
  details?: unknown;
};

/**
 * The reason phrase of an HTTP status (`404` → `"Not Found"`), which the
 * envelope's `message` defaults to; the number itself for a status Node
 * doesn't know.
 */
export function getStatusMessage(status: number): string {
  const statusMessage = STATUS_CODES[status];
  return typeof statusMessage === "string" && statusMessage.length > 0
    ? statusMessage
    : String(status);
}

/** Whether a route may throw `status`: an integer from 400 to 499. */
export function isClientErrorStatus(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 499;
}

/**
 * Construction options for `ApiError`.
 */
export type ApiErrorInit<TIssue = ApiErrorIssue> = {
  /**
   * HTTP status. Runtime validation expects thrown statuses to be 4xx.
   */
  status: number;
  /**
   * Stable machine-readable business code.
   * Example: `USER_NOT_FOUND`
   */
  code?: string;
  /**
   * Structured payload to expose in error responses.
   */
  data?: unknown;
  /**
   * Optional override for default status text.
   */
  message?: string;
  /**
   * Optional issue/sub-error list.
   */
  issues?: TIssue[];
  /**
   * Optional response headers.
   */
  headers?: Record<string, string>;
};

/**
 * The error a route throws to answer with a 4xx: what `c.error(...)` makes.
 *
 * The pipeline sends it as the error envelope (`code`, `message`, `data`,
 * `issues`), checked against the route's `.throws()`; see
 * `docs/concepts/error-handling.md`.
 */
export class ApiError<TIssue = ApiErrorIssue> extends Error {
  public readonly status: number;
  // `| undefined`: class fields are defined on every instance, given or not.
  public readonly code?: string | undefined;
  public readonly data?: unknown;
  public readonly headers?: Record<string, string> | undefined;
  public readonly issues: TIssue[];

  public constructor(status: number);
  public constructor(init: ApiErrorInit<TIssue>);
  public constructor(statusOrInit: number | ApiErrorInit<TIssue>) {
    const init =
      typeof statusOrInit === "number"
        ? { status: statusOrInit }
        : statusOrInit;
    super(init.message ?? getStatusMessage(init.status));

    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.data = init.data;
    this.headers = init.headers;
    this.issues = [...(init.issues ?? [])];
  }

  /** Appends one issue; returns the error, for chaining. */
  public addIssue(issue: TIssue): this {
    this.issues.push(issue);
    return this;
  }

  /** Appends several issues; returns the error, for chaining. */
  public addIssues(issues: TIssue[]): this {
    this.issues.push(...issues);
    return this;
  }
}

/** Anything a route threw, in the shape the error envelope is made from. */
export type ThrownError = {
  status: number;
  code?: string;
  message: string;
  data?: unknown;
  /** Absent when there are none. */
  issues?: readonly unknown[];
  headers?: Record<string, string>;
};

/**
 * Reads what a procedure, handler, middleware or hook threw: an `ApiError`
 * as it is, a number as that status (`throw 404`), anything else as a 500.
 * Whether the status may be sent is the pipeline's to decide.
 */
export function normalizeThrown(error: unknown): ThrownError {
  if (error instanceof ApiError) {
    return {
      status: error.status,
      ...(error.code !== undefined && { code: error.code }),
      message: error.message,
      ...(error.data !== undefined && { data: error.data }),
      ...(error.issues.length > 0 && { issues: error.issues }),
      ...(error.headers !== undefined && { headers: error.headers }),
    };
  }
  if (typeof error === "number") {
    return { status: error, message: getStatusMessage(error) };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: getStatusMessage(500),
  };
}
