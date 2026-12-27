/**
 * `compute`, run once per object: later calls with the same one get the first
 * result. It's kept only as long as the object itself, so a key that is
 * replaced takes its result along. A `compute` that throws runs again.
 */
export function memoizeByObject<TKey extends object, TResult extends {}>(
  compute: (key: TKey) => TResult,
): (key: TKey) => TResult {
  const results = new WeakMap<TKey, TResult>();
  return (key) => {
    let result = results.get(key);
    if (result === undefined) {
      result = compute(key);
      results.set(key, result);
    }
    return result;
  };
}

/**
 * `run`, at most once: every call returns what the first one did, a rejected
 * promise included. For a `next()` that a caller may call twice, or await
 * without returning, and that must still run what follows it once.
 */
export function once<TResult>(run: () => TResult): () => TResult {
  let result: { value: TResult } | undefined;
  return () => (result ??= { value: run() }).value;
}
