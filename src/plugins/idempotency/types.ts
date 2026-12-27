/** A response as the store keeps it. Plain JSON, so any store can hold it. */
export type IdempotencyStoredResponse = {
  status: number;
  headers: [name: string, value: string][];
  /** The body's bytes, base64-encoded. */
  body: string;
};

/** What the store holds for a key. Plain JSON. */
export type IdempotencyRecord = {
  /** Hash of the request the key was first used for. */
  fingerprint: string;
  /** Random ID of the attempt that wrote the record. */
  attempt: string;
  /** The answer; absent while the attempt is still running. */
  response?: IdempotencyStoredResponse;
};

/**
 * Where idempotency keys and their responses are kept.
 *
 * The bundled {@link InMemoryIdempotencyStore} covers one process. With
 * several, implement this on something they share, such as Redis.
 */
export type IdempotencyStore = {
  /**
   * Stores `record` under `key` for `ttlMs`, unless the key already holds one.
   *
   * Must be atomic: of two concurrent calls for a key, exactly one may win.
   *
   * @returns `undefined` when `record` was stored, otherwise the existing record.
   */
  claim(
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ): Promise<IdempotencyRecord | undefined>;
  /**
   * Replaces the key's record with the finished `record` for `ttlMs`, if the
   * key still belongs to `record.attempt`.
   */
  complete(
    key: string,
    record: IdempotencyRecord,
    ttlMs: number,
  ): Promise<void>;
  /** Forgets the key, if it still belongs to `attempt`. */
  release(key: string, attempt: string): Promise<void>;
};

/** Settings of the `idempotency` route-config key. */
export type RouteIdempotencyConfig = {
  /**
   * Whether a request without an `Idempotency-Key` is refused with a 400
   * `IDEMPOTENCY_KEY_REQUIRED`. Defaults to `false`: it runs as usual.
   */
  required?: boolean;
};

/** The route-config key {@link IdempotencyPlugin} adds. */
export type IdempotencyRouteConfigExtension = {
  /**
   * Whether the route honors the `Idempotency-Key` header. `true` is
   * `{ required: false }`. Applies to POST, PUT, PATCH and DELETE: turning it
   * on in a GET or OPTIONS method's own `.config()` is a compile error.
   */
  idempotency?: boolean | RouteIdempotencyConfig;
};

declare module "../../types/config.js" {
  interface WriteOnlyRouteConfigKeys {
    idempotency: "Idempotency applies to POST, PUT, PATCH and DELETE: repeating a GET or OPTIONS request is already harmless";
  }
}
