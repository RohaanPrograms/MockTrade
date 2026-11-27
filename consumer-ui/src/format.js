const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const plain = new Intl.NumberFormat('en-US');

const missing = (value) => value === null || value === undefined || Number.isNaN(value);

export const money = (value) => (missing(value) ? '—' : usd.format(value));
export const count = (value) => (missing(value) ? '—' : plain.format(value));

export function signedMoney(value) {
  if (missing(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${usd.format(Math.abs(value))}`;
}

export function percent(value, { signed = true } = {}) {
  if (missing(value)) return '—';
  const sign = signed ? (value > 0 ? '+' : value < 0 ? '−' : '') : '';
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

export const tone = (value) => (value > 0 ? 'up' : value < 0 ? 'down' : 'flat');

export function timeAgo(date) {
  if (!date) return '';
  const seconds = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(date).toLocaleString();
}

export function dateTime(date) {
  return date ? new Date(date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

/** Unique ID for each trade attempt; a retry reuses it so S4 never executes the trade twice. */
export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
