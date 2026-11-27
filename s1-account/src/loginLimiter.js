/**
 * Slows down password guessing: after `maxFailures` wrong passwords for one username within
 * `windowMs`, further attempts are refused until the oldest failure leaves the window.
 * Kept in memory (per instance), which is enough for this project.
 */
export function createLoginLimiter({ maxFailures = 5, windowMs = 5 * 60_000, now = () => Date.now() } = {}) {
  const failures = new Map(); // username -> timestamps of recent failures

  const recent = (key) => {
    const list = (failures.get(key) || []).filter((t) => now() - t < windowMs);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  };

  return {
    /** Seconds until another attempt is allowed, or 0 if allowed now. */
    retryAfterSeconds(key) {
      const list = recent(key);
      if (list.length < maxFailures) return 0;
      return Math.max(1, Math.ceil((list[0] + windowMs - now()) / 1000));
    },
    recordFailure(key) {
      failures.set(key, [...recent(key), now()]);
    },
    reset(key) {
      failures.delete(key);
    },
  };
}
