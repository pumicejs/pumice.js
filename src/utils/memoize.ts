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
