/**
 * Route discovery on the file system: which files under `rootDir` are route
 * and middleware files, the order they are imported in, and which
 * middlewares apply to a route file.
 */
import { readdir, stat } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import type { AnyMiddlewareDefinition } from "../types/middleware.js";
import { pathSegments, toPosixPath } from "../parser.js";

/** The source files discovery imports. */
const SUPPORTED_EXTENSIONS: ReadonlySet<string> = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
]);

/** The route and middleware files to import, each in import order. */
export type DiscoveredFiles = {
  /** Every one of them, as absolute paths. */
  all: string[];
  middlewareFiles: string[];
  routeFiles: string[];
};

function isDynamicSegment(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]");
}

/**
 * True for file basenames that declare a middleware scope:
 * `middleware.{ts,js,...}` or any `*.mw.{ts,js,...}`.
 */
function isMiddlewareFile(filePath: string): boolean {
  const fileName = pathSegments(filePath).at(-1) ?? "";
  const baseName = fileName.slice(
    0,
    fileName.length - extname(fileName).length,
  );
  return baseName === "middleware" || baseName.endsWith(".mw");
}

/**
 * Orders route files so static segments come before dynamic ones at the same
 * depth.
 *
 * Without this, discovery of `/users/[id]/route.ts` and `/users/me/route.ts`
 * loads `[id]` first (ASCII `[` < `m`); Hono's router then matches `/users/:id`
 * before `/users/me` for a request to `/users/me`. Comparing segment-by-segment
 * and ordering dynamic `[x]` segments after any static peer fixes this.
 */
function compareRouteFilePaths(filePathA: string, filePathB: string): number {
  const segmentsA = pathSegments(filePathA);
  const segmentsB = pathSegments(filePathB);
  const sharedLength = Math.min(segmentsA.length, segmentsB.length);

  for (let index = 0; index < sharedLength; index += 1) {
    // Within both lengths.
    const segmentA = segmentsA[index]!;
    const segmentB = segmentsB[index]!;
    if (segmentA === segmentB) {
      continue;
    }
    const dynamicA = isDynamicSegment(segmentA);
    const dynamicB = isDynamicSegment(segmentB);
    if (dynamicA !== dynamicB) {
      return dynamicA ? 1 : -1;
    }
    return segmentA.localeCompare(segmentB);
  }
  return segmentsA.length - segmentsB.length;
}

/**
 * Whether discovery imports a file of this name: a source file with a
 * supported extension, but not a declaration file, nor a test kept next to
 * its route (`route.test.ts`, `users.spec.mjs`).
 */
function isDiscoverableFileName(fileName: string): boolean {
  const extension = extname(fileName);
  if (!SUPPORTED_EXTENSIONS.has(extension)) {
    return false;
  }
  const stem = fileName.slice(0, -extension.length);
  return !(
    stem.endsWith(".d") ||
    stem.endsWith(".test") ||
    stem.endsWith(".spec")
  );
}

/** Every discoverable file under `dirPath`, at any depth. */
async function walkSourceFiles(dirPath: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkSourceFiles(fullPath)));
    } else if (entry.isFile() && isDiscoverableFileName(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * The route and middleware files of an app: the discoverable files under
 * `<rootDir>/<basePath>` (all of `rootDir` when `basePath` is empty).
 *
 * An app without that folder has no routes yet. A `rootDir` that doesn't
 * exist is a mistake, and throws.
 */
export async function discoverRouteFiles(
  rootDir: string,
  basePath: string,
): Promise<DiscoveredFiles> {
  await stat(rootDir);
  let all: string[];
  try {
    all = await walkSourceFiles(join(rootDir, ...pathSegments(basePath)));
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error;
    }
    all = [];
  }
  return {
    all,
    middlewareFiles: all.filter(isMiddlewareFile).sort(compareRouteFilePaths),
    routeFiles: all
      .filter((filePath) => !isMiddlewareFile(filePath))
      .sort(compareRouteFilePaths),
  };
}

/** A directory path as a map key: forward slashes, no trailing slash. */
function directoryKey(dirPath: string): string {
  const normalized = toPosixPath(dirPath);
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

/**
 * The middlewares registered by middleware files, by the directory they
 * apply to: their own and everything below it.
 */
export class DirectoryMiddlewares {
  private readonly byDirectory = new Map<string, AnyMiddlewareDefinition[]>();

  /** Adds a middleware for the directory of `filePath`, after the ones already there. */
  public add(filePath: string, middleware: AnyMiddlewareDefinition): void {
    const key = directoryKey(dirname(filePath));
    const existing = this.byDirectory.get(key);
    if (existing) {
      existing.push(middleware);
    } else {
      this.byDirectory.set(key, [middleware]);
    }
  }

  public clear(): void {
    this.byDirectory.clear();
  }

  /**
   * The middlewares that apply to a route file: those of its directory and
   * of each one above it up to `rootDir`, outermost first, so they run in the
   * order of the file tree.
   */
  public forRouteFile(
    routeFilePath: string,
    rootDir: string,
  ): AnyMiddlewareDefinition[] {
    const root = directoryKey(rootDir);
    const innermostFirst: AnyMiddlewareDefinition[][] = [];

    let current = directoryKey(dirname(routeFilePath));
    while (true) {
      const middlewares = this.byDirectory.get(current);
      if (middlewares) {
        innermostFirst.push(middlewares);
      }
      const parent = directoryKey(dirname(current));
      if (current === root || parent === current) {
        break;
      }
      current = parent;
    }
    return innermostFirst.reverse().flat();
  }
}
