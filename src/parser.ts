/**
 * Route file paths and the URL paths they become (`[id]` → `:id`, `(group)`
 * and `route` / `index` dropped), and the path helpers discovery shares.
 */
import { extname } from "node:path";
import type { FilePathToUrlPathOptions } from "./types/parser.js";

/** The folder under `rootDir` that holds the routes, unless `basePath` says otherwise. */
export const DEFAULT_BASE_PATH = "routes";

/** `path` with forward slashes, as on POSIX, whatever the platform wrote. */
export function toPosixPath(path: string): string {
  return path.replaceAll("\\", "/");
}

/** The non-empty segments of a file system path, with either separator. */
export function pathSegments(path: string): string[] {
  return toPosixPath(path)
    .split("/")
    .filter((segment) => segment.length > 0);
}

/**
 * Where `sequence` first appears in `segments`, as a run of whole segments;
 * `undefined` when it doesn't, or when it is empty.
 */
function findSegmentSequence(
  segments: readonly string[],
  sequence: readonly string[],
): number | undefined {
  if (sequence.length === 0) {
    return undefined;
  }
  for (let index = 0; index <= segments.length - sequence.length; index += 1) {
    if (
      sequence.every((segment, offset) => segments[index + offset] === segment)
    ) {
      return index;
    }
  }
  return undefined;
}

/** `[id]` → `:id`; any other segment as it is. */
function toRouteSegment(segment: string): string {
  const dynamicMatch = /^\[(.+)\]$/.exec(segment);
  return dynamicMatch ? `:${dynamicMatch[1]}` : segment;
}

/**
 * A "routing group" directory like `(auth-stuff)` — organizational only, does
 * NOT contribute a segment to the URL path.
 */
function isGroupSegment(segment: string): boolean {
  return (
    segment.length >= 2 && segment.startsWith("(") && segment.endsWith(")")
  );
}

/**
 * The URL path a route file serves: the part of `filePath` after the first
 * run of `basePath` segments (all of it when there is none), without its
 * extension, `route` or `index` file name and `(group)` folders, with
 * `[param]` as `:param`.
 *
 * @example
 * ```ts
 * filePathToUrlPath("routes/(admin)/users/[id]/route.ts"); // "/users/:id"
 * filePathToUrlPath("src/api/v1/health.ts", { basePath: "api/v1" }); // "/health"
 * ```
 */
export function filePathToUrlPath(
  filePath: string,
  options: FilePathToUrlPathOptions = {},
): string {
  const basePathSegments = pathSegments(options.basePath ?? DEFAULT_BASE_PATH);
  const posixPath = toPosixPath(filePath);
  const extension = extname(posixPath);
  const segments = pathSegments(
    extension ? posixPath.slice(0, -extension.length) : posixPath,
  );

  const routeRootIndex = findSegmentSequence(segments, basePathSegments);
  const scoped =
    routeRootIndex === undefined
      ? segments
      : segments.slice(routeRootIndex + basePathSegments.length);

  const lastSegment = scoped.at(-1);
  if (lastSegment === "route" || lastSegment === "index") {
    scoped.pop();
  }

  const routeSegments = scoped
    .filter((segment) => !isGroupSegment(segment))
    .map(toRouteSegment);
  return `/${routeSegments.join("/")}`;
}
