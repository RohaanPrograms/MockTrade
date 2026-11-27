/**
 * Keeps S2 inside the Alpha Vantage free quota (S2-QR5, ASR8): at most `perMinute` requests in any
 * 60 s and `perDay` requests per UTC day. When Alpha Vantage itself reports a limit, S2 stops asking
 * until the limit should have reset, instead of spending more requests on refusals.
 *
 * The counts are per S2 instance and restart at zero when S2 restarts; Alpha Vantage's own refusal
 * (block()) is the backstop for anything this count misses, such as teammates sharing the same key.
 */
const utcDay = (time) => new Date(time).toISOString().slice(0, 10);
const nextUtcMidnight = (time) => {
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
};

export function createQuota({ perMinute = 5, perDay = 25, now = () => Date.now() } = {}) {
  let day = utcDay(now());
  let usedToday = 0;
  let lastMinute = [];
  let blockedUntil = 0;
  let blockReason = null;

  const roll = () => {
    const today = utcDay(now());
    if (today !== day) {
      day = today;
      usedToday = 0;
    }
    lastMinute = lastMinute.filter((t) => now() - t < 60_000);
  };

  return {
    /** Counts one request and returns null if it may be sent, otherwise the reason it may not. */
    tryAcquire() {
      roll();
      if (now() < blockedUntil) return blockReason;
      if (usedToday >= perDay) return `daily limit of ${perDay} requests reached`;
      if (lastMinute.length >= perMinute) return `limit of ${perMinute} requests per minute reached`;
      usedToday += 1;
      lastMinute.push(now());
      return null;
    },

    block(scope) {
      blockedUntil = scope === 'day' ? nextUtcMidnight(now()) : now() + 60_000;
      blockReason = scope === 'day' ? 'Alpha Vantage daily limit reached' : 'Alpha Vantage per-minute limit reached';
    },

    status() {
      roll();
      return {
        requestsToday: usedToday,
        dailyLimit: perDay,
        requestsLastMinute: lastMinute.length,
        perMinuteLimit: perMinute,
        blockedUntil: now() < blockedUntil ? new Date(blockedUntil).toISOString() : null,
        blockReason: now() < blockedUntil ? blockReason : null,
      };
    },
  };
}
