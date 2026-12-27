/**
 * Request validation: a route's body (JSON or multipart), query, headers and
 * path params, parsed with its schemas. Every part is checked, so a 400
 * names every issue at once.
 */
import type { Context } from "hono";
import type { UploadedFile } from "../types/file.js";
import type { RouteParamsSchema, RouteSchema } from "../types/schema.js";
import { createApiJsonErrorResponse } from "../http/json-envelope.js";
import { coercePathParams, coerceStringFields } from "./coercion.js";
import { extractMultipart, type MultipartExtraction } from "./multipart.js";
import { parseWithSchema } from "./parse.js";

/** A request's parts after validation, as the handler's context gets them. */
export type ValidatedRequest = {
  body: unknown;
  query: unknown;
  /** Only for a route that declares headers. */
  headers: unknown;
  params: unknown;
  file?: UploadedFile;
  files?: UploadedFile[];
};

/** What {@link validateRouteRequest} found: the parts, or the 400 to send. */
export type RequestValidation =
  { ok: true; data: ValidatedRequest } | { ok: false; response: Response };

/** The issues of each part that failed, as `data` of the 400. */
type RequestIssues = {
  body?: unknown[];
  files?: unknown[];
  query?: unknown[];
  headers?: unknown[];
  params?: unknown[];
};

/** Every header as sent, by its lower-case name. */
export function normalizeHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(headers.entries());
}

/** The query string as a record; a repeated key keeps its last value (REVIEW §1.5). */
function normalizeQuery(url: string): Record<string, string> {
  if (!url.includes("?")) {
    return {};
  }
  return Object.fromEntries(new URL(url).searchParams.entries());
}

/** An issue for a body that couldn't be read at all, under `data.body`. */
function unreadableBody(message: string, error: unknown) {
  return {
    message,
    code: "invalid_body",
    reason: error instanceof Error ? error.message : "Unknown parsing error",
  };
}

/**
 * The request body parsed as JSON; `undefined` when there is none, so an
 * optional body schema can accept a request without one.
 *
 * @throws when the body isn't JSON, with the parser's error as `cause`.
 */
async function readJsonBody(
  context: Context,
): Promise<{ parsed: unknown; raw: string }> {
  const raw = await context.req.text();
  if (raw === "") {
    return { parsed: undefined, raw };
  }
  try {
    return { parsed: JSON.parse(raw), raw };
  } catch (error) {
    throw new Error(
      `Malformed JSON body${error instanceof Error ? `: ${error.message}` : ""}`,
      { cause: error },
    );
  }
}

/**
 * Whether a body that failed as a string was JSON encoded twice
 * (`"{\"a\":1}"`), which deserves its own hint.
 */
function isDoubleEncodedJson(
  parsed: unknown,
  raw: string,
  issues: ReadonlyArray<{ code: string; expected?: unknown }>,
): boolean {
  const first = issues.at(0);
  const text = raw.trimStart();
  return (
    typeof parsed === "string" &&
    (text.startsWith('"{') || text.startsWith('"[')) &&
    first?.code === "invalid_type" &&
    first.expected === "object"
  );
}

/**
 * Validates the body (or multipart form), query, headers and path params of
 * a request against a route's schemas.
 *
 * Strings in the query, the path and a form are coerced first where the
 * schema wants numbers or booleans (`schema/coercion.ts`). A part without a
 * schema passes as it came: the query as a record of strings, the path
 * params likewise, the form fields as the body. Throws only what the app's
 * own schema code throws (a `.transform()` or `.refine()` that fails rather
 * than rejecting); the pipeline answers that as a 500.
 *
 * @param paramsSchema The route's params merged with its procedures'.
 */
export async function validateRouteRequest(
  context: Context,
  schema: RouteSchema | undefined,
  paramsSchema: RouteParamsSchema | undefined,
): Promise<RequestValidation> {
  const query = normalizeQuery(context.req.url);
  const data: ValidatedRequest = {
    body: undefined,
    query,
    headers: undefined,
    params: coercePathParams(context.req.param(), paramsSchema),
  };
  const issues: RequestIssues = {};

  if (schema?.file || schema?.files) {
    let extraction: MultipartExtraction | undefined;
    try {
      extraction = await extractMultipart(context, schema.file, schema.files);
    } catch (error) {
      issues.body = [unreadableBody("Invalid multipart form body.", error)];
    }
    if (extraction) {
      if (extraction.issues.length > 0) {
        issues.files = extraction.issues;
      }
      if (extraction.file) {
        data.file = extraction.file;
      }
      if (extraction.files) {
        data.files = extraction.files;
      }
      if (schema.body) {
        const result = await parseWithSchema(
          schema.body,
          coerceStringFields(extraction.body, schema.body),
        );
        if (result.success) {
          data.body = result.data;
        } else {
          issues.body = result.error.issues;
        }
      } else {
        data.body = extraction.body;
      }
    }
  } else if (schema?.body) {
    let body: { parsed: unknown; raw: string } | undefined;
    try {
      body = await readJsonBody(context);
    } catch (error) {
      issues.body = [unreadableBody("Invalid request body.", error)];
    }
    if (body) {
      const result = await parseWithSchema(schema.body, body.parsed);
      if (result.success) {
        data.body = result.data;
      } else if (
        isDoubleEncodedJson(body.parsed, body.raw, result.error.issues)
      ) {
        issues.body = [
          {
            message:
              "Request body appears to be a JSON string instead of a JSON object.",
            code: "invalid_body",
            reason:
              "Remove wrapping quotes around the JSON body (double-encoded JSON).",
          },
        ];
      } else {
        issues.body = result.error.issues;
      }
    }
  }

  if (schema?.query) {
    const result = await parseWithSchema(
      schema.query,
      coerceStringFields(query, schema.query),
    );
    if (result.success) {
      data.query = result.data;
    } else {
      issues.query = result.error.issues;
    }
  }

  if (schema?.headers) {
    const result = await parseWithSchema(
      schema.headers,
      normalizeHeaders(context.req.raw.headers),
    );
    if (result.success) {
      data.headers = result.data;
    } else {
      issues.headers = result.error.issues;
    }
  }

  if (paramsSchema) {
    const result = await parseWithSchema(paramsSchema, data.params);
    if (result.success) {
      data.params = result.data;
    } else {
      issues.params = result.error.issues;
    }
  }

  if (Object.keys(issues).length > 0) {
    return {
      ok: false,
      response: createApiJsonErrorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "Request validation failed.",
        data: issues,
      }),
    };
  }
  return { ok: true, data };
}
