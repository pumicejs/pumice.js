import { AsyncLocalStorage } from "node:async_hooks";

/** What `/context`'s middleware sets for the request, as a tracing library would. */
export const requestStore = new AsyncLocalStorage<string>();

/** What `/context`'s handler found in it, step by step. */
export const found: Array<{ step: string; store: string | undefined }> = [];
