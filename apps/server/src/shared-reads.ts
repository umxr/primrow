/**
 * Runs one read of a key at a time. The callers that come during a read share the next one. It
 * starts after all of them, so that nobody gets a value from before the call.
 */
export function shareReads<K, T>(read: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const active = new Map<K, Promise<void>>();
  const next = new Map<K, Promise<T>>();

  function start(key: K) {
    next.delete(key);
    const result = read(key);
    const end = () => void active.delete(key);
    active.set(key, result.then(end, end));
    return result;
  }

  return (key) => {
    const waiting = next.get(key);
    if (waiting) return waiting;
    const before = active.get(key);
    if (!before) return start(key);
    const own = before.then(() => start(key));
    next.set(key, own);
    return own;
  };
}
