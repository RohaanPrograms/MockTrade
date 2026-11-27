/**
 * Small HTTP helper shared by the services (Node 22+) and the browser consumer.
 *
 * Every call has a timeout (PR2 Section 8, tactic "bound execution times"), and failures are
 * reported as typed errors so a caller can tell "too slow" (TimeoutError) from
 * "could not connect" (NetworkError). Uses only fetch and AbortController, so it runs in browsers too.
 */

export class TimeoutError extends Error {
  constructor(url, timeoutMs) {
    super(`No response from ${url} within ${timeoutMs} ms`);
    this.name = 'TimeoutError';
    this.code = 'TIMEOUT';
    this.url = url;
  }
}

export class NetworkError extends Error {
  constructor(url, cause) {
    const detail = cause?.cause?.code || cause?.code || cause?.message;
    super(`Could not connect to ${url}${detail ? ` (${detail})` : ''}`);
    this.name = 'NetworkError';
    this.code = 'NETWORK';
    this.url = url;
    this.cause = cause;
    // True when the request certainly never reached the server (Node only; browsers do not say).
    const causeCode = cause?.cause?.code || cause?.code;
    this.refused = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(causeCode);
  }
}

/**
 * fetch + JSON with a timeout. Resolves with { ok, status, data } for any HTTP status;
 * rejects only with TimeoutError, NetworkError, or the caller's own abort.
 */
export async function fetchJson(url, { method = 'GET', headers = {}, body, timeoutMs = 2000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const init = { method, headers: { Accept: 'application/json', ...headers }, signal: controller.signal };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  try {
    const res = await fetch(url, init);
    const text = await res.text(); // still inside the timeout window
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (controller.signal.aborted) throw new TimeoutError(url, timeoutMs);
    throw new NetworkError(url, err);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/** Reads the `{ error: { code, message } }` body every MockTrade service returns on failure. */
export function errorFrom(res, fallbackMessage = 'Request failed') {
  const error = res?.data?.error;
  return {
    status: res?.status ?? 0,
    code: error?.code || `HTTP_${res?.status ?? 0}`,
    message: error?.message || `${fallbackMessage} (HTTP ${res?.status ?? '?'})`,
    details: error?.details,
  };
}
