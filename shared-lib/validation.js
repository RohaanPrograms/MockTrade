/** Input checks used by more than one service. */

// Tickers such as AAPL, BRK.B, RY.TO, TSCO.LON, 7203.T
export const TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;

/** Upper-cases and validates a ticker; returns null when it is not a plausible symbol. */
export function normaliseTicker(value) {
  if (typeof value !== 'string') return null;
  const ticker = value.trim().toUpperCase();
  return TICKER_PATTERN.test(ticker) ? ticker : null;
}

/** Whole number in 1..max, from a number or a numeric string; otherwise null. */
export function parsePositiveInt(value, { max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

/** Client-chosen request IDs (UUIDs in practice): short and URL-safe. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
