/**
 * Reading a `multipart/form-data` body: the uploads a route declares with
 * `.file()` / `.files()`, checked against their limits, and the other fields
 * as the body its schema validates.
 */
import type { Context } from "hono";
import type {
  AllowedFileType,
  FileConfig,
  FilesConfig,
} from "../types/file.js";

/** The field an upload arrives in when `.file()` / `.files()` names none. */
export const DEFAULT_FILE_FIELD_NAME = "file";
export const DEFAULT_FILES_FIELD_NAME = "files";

/** One thing wrong with the uploads, reported under `data.files` of the 400. */
export type FileValidationIssue = {
  message: string;
  code: string;
  fieldName: string;
  file?: { name: string; type: string; size: number };
};

/** What a multipart body held. */
export type MultipartExtraction = {
  /** The fields other than the uploads; a repeated field is an array. */
  body: Record<string, FormDataEntryValue | FormDataEntryValue[]>;
  /** The `.file()` upload, when it passed its checks. */
  file?: File;
  /** The `.files()` uploads that passed their checks. */
  files?: File[];
  issues: FileValidationIssue[];
};

/**
 * Whether `file` is of an allowed type: `.png` matches the name's extension,
 * `image/*` the type's prefix, anything else the whole type. Both come from
 * the client (REVIEW §2.5: the bytes aren't checked).
 */
function matchesAllowedType(file: File, allowed: AllowedFileType): boolean {
  const normalizedAllowed = allowed.trim().toLowerCase();
  if (normalizedAllowed.length === 0) {
    return false;
  }
  if (normalizedAllowed.startsWith(".")) {
    return file.name.toLowerCase().endsWith(normalizedAllowed);
  }
  if (normalizedAllowed.endsWith("/*")) {
    const prefix = normalizedAllowed.slice(0, -1);
    return file.type.toLowerCase().startsWith(prefix);
  }
  return file.type.toLowerCase() === normalizedAllowed;
}

/** The first limit `file` breaks, or `undefined` when it keeps them all. */
function checkFile(
  file: File,
  fieldName: string,
  config: Pick<FileConfig, "maxSize" | "minSize" | "allowedTypes">,
): FileValidationIssue | undefined {
  const issue = (code: string, message: string): FileValidationIssue => ({
    message,
    code,
    fieldName,
    file: { name: file.name, type: file.type, size: file.size },
  });

  if (typeof config.maxSize === "number" && file.size > config.maxSize) {
    return issue(
      "file_too_large",
      `File "${file.name}" exceeds max size of ${config.maxSize} bytes (got ${file.size}).`,
    );
  }
  if (typeof config.minSize === "number" && file.size < config.minSize) {
    return issue(
      "file_too_small",
      `File "${file.name}" is below min size of ${config.minSize} bytes (got ${file.size}).`,
    );
  }
  if (
    config.allowedTypes !== undefined &&
    config.allowedTypes.length > 0 &&
    !config.allowedTypes.some((allowed) => matchesAllowedType(file, allowed))
  ) {
    return issue(
      "file_type_not_allowed",
      `File "${file.name}" has disallowed type "${file.type}".`,
    );
  }
  return undefined;
}

/** The `.file()` upload in `entries`, or the issues that keep it out. */
function extractSingleFile(
  entries: FormDataEntryValue[],
  fieldName: string,
  config: FileConfig,
  issues: FileValidationIssue[],
): File | undefined {
  const files = entries.filter((entry) => entry instanceof File);
  if (entries.length > 1) {
    issues.push({
      message: `Field "${fieldName}" expects a single file upload.`,
      code: "too_many_files",
      fieldName,
    });
    return undefined;
  }
  const [file] = files;
  if (file === undefined) {
    if (config.required !== false) {
      issues.push({
        message: `Field "${fieldName}" is required.`,
        code: "file_missing",
        fieldName,
      });
    }
    return undefined;
  }
  const issue = checkFile(file, fieldName, config);
  if (issue) {
    issues.push(issue);
    return undefined;
  }
  return file;
}

/** The `.files()` uploads in `entries` that keep their limits, and the issues. */
function extractFileList(
  entries: FormDataEntryValue[],
  fieldName: string,
  config: FilesConfig,
  issues: FileValidationIssue[],
): File[] {
  const files = entries.filter((entry) => entry instanceof File);

  const minCount = config.minCount ?? 0;
  if (files.length < minCount) {
    issues.push({
      message: `Field "${fieldName}" requires at least ${minCount} files (got ${files.length}).`,
      code: "too_few_files",
      fieldName,
    });
  }
  if (typeof config.maxCount === "number" && files.length > config.maxCount) {
    issues.push({
      message: `Field "${fieldName}" accepts at most ${config.maxCount} files (got ${files.length}).`,
      code: "too_many_files",
      fieldName,
    });
  }

  const accepted: File[] = [];
  let totalSize = 0;
  for (const file of files) {
    totalSize += file.size;
    const issue = checkFile(file, fieldName, config);
    if (issue) {
      issues.push(issue);
    } else {
      accepted.push(file);
    }
  }
  if (
    typeof config.totalMaxSize === "number" &&
    totalSize > config.totalMaxSize
  ) {
    issues.push({
      message: `Field "${fieldName}" total size ${totalSize} bytes exceeds limit ${config.totalMaxSize}.`,
      code: "files_total_too_large",
      fieldName,
    });
  }
  return accepted;
}

/**
 * Reads the request's form data: the declared uploads, checked, and every
 * other field as the body.
 *
 * @throws when the body isn't `multipart/form-data` (or urlencoded), with
 *   the parser's reason as `cause`; the caller turns it into a 400.
 */
export async function extractMultipart(
  context: Context,
  fileConfig: FileConfig | undefined,
  filesConfig: FilesConfig | undefined,
): Promise<MultipartExtraction> {
  let formData: FormData;
  try {
    formData = await context.req.formData();
  } catch (error) {
    throw new Error(
      `Malformed multipart/form-data body${
        error instanceof Error ? `: ${error.message}` : ""
      }`,
      { cause: error },
    );
  }

  const extraction: MultipartExtraction = { body: {}, issues: [] };
  const uploadFields = new Set<string>();

  if (fileConfig) {
    const fieldName = fileConfig.fieldName ?? DEFAULT_FILE_FIELD_NAME;
    uploadFields.add(fieldName);
    const file = extractSingleFile(
      formData.getAll(fieldName),
      fieldName,
      fileConfig,
      extraction.issues,
    );
    if (file) {
      extraction.file = file;
    }
  }
  if (filesConfig) {
    const fieldName = filesConfig.fieldName ?? DEFAULT_FILES_FIELD_NAME;
    uploadFields.add(fieldName);
    extraction.files = extractFileList(
      formData.getAll(fieldName),
      fieldName,
      filesConfig,
      extraction.issues,
    );
  }

  for (const name of new Set(formData.keys())) {
    if (!uploadFields.has(name)) {
      const values = formData.getAll(name);
      // A name `keys()` gave has at least one value.
      extraction.body[name] = values.length > 1 ? values : values[0]!;
    }
  }
  return extraction;
}
