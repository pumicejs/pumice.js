import type { Hash } from "node:crypto";

/** How much of a body is turned into text at a time. */
export const SLICE_BYTES = 64 * 1024;

/**
 * Hashes a multipart body with `--` in place of its delimiter, so that the same
 * parts always give the same hash: a retry separates them with a new random
 * boundary.
 *
 * What lies between two delimiters is hashed where it is, because a copy of an
 * upload costs as much memory as the upload. The text around a delimiter is
 * replaced a slice at a time, not one delimiter after the other: the client
 * chooses the boundary, and a short one can be in the body millions of times.
 */
export function hashMultipart(hash: Hash, body: Buffer): void {
  // The delimiter is the body's first line.
  const length = body.indexOf("\r\n");
  if (length <= 0 || length > SLICE_BYTES) {
    hash.update(body);
    return;
  }
  const delimiter = body.toString("latin1", 0, length);

  let from = 0;
  for (let at = 0; at !== -1; at = body.indexOf(delimiter, from, "latin1")) {
    hash.update(body.subarray(from, at));
    const to = Math.min(at + length + SLICE_BYTES, body.length);
    const parts = body.toString("latin1", at, to).split(delimiter);
    const rest = parts.pop() ?? "";
    // The slice can end inside a delimiter, so its last bytes are looked at again.
    const kept = Math.min(rest.length, length - 1);
    parts.push(rest.slice(0, rest.length - kept));
    hash.update(parts.join("--"), "latin1");
    from = to - kept;
  }
  hash.update(body.subarray(from));
}
