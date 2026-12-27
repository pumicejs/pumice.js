/**
 * The framework's console output, in one place: progress lines (registered
 * routes, the listening address) to stdout, problems with an app's routes to
 * stderr.
 *
 * Every such line goes through here, so a future `logger` option replaces
 * these functions and nothing else (docs/development/roadmap.md, "Quiet by
 * default").
 */

/* eslint-disable no-console -- the framework's one console writer, see above */

/** A progress line, to stdout. */
export function logInfo(...values: unknown[]): void {
  console.log(...values);
}

/** Something an app should fix that didn't fail the request, to stderr. */
export function logWarn(...values: unknown[]): void {
  console.warn(...values);
}

/** A request that failed on the server's side, to stderr. */
export function logError(...values: unknown[]): void {
  console.error(...values);
}

/* eslint-enable no-console */

/**
 * What a log line says about a thrown value: an `Error`'s name, message and
 * stack as plain fields, which loggers that serialize their arguments keep;
 * anything else as it is.
 */
export function describeThrown(error: unknown): unknown {
  return error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : error;
}
