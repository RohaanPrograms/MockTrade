/**
 * Calls a MockTrade service by name: find its URL through the registry (with failover), then call
 * it directly. The registry never carries the request itself (client-side discovery, PR2 Section 5.5).
 */
import { fetchJson } from '@mocktrade/shared-lib/http';
import { registry } from './registry.js';
import { clearSession, getToken } from './session.js';
import { serviceLabel } from './config.js';

export class ApiError extends Error {
  constructor({ message, status = 0, code = 'ERROR', kind = 'http', service = null, details = null }) {
    super(message);
    this.name = 'ApiError';
    Object.assign(this, { status, code, kind, service, details });
  }

  /** True when the service could not be reached at all (not registered, down or too slow). */
  get unavailable() {
    return this.kind === 'unavailable' || this.kind === 'timeout';
  }
}

export async function api(service, path, { method = 'GET', body, auth = false, timeoutMs = 10_000 } = {}) {
  let baseUrl;
  try {
    baseUrl = await registry.lookup(service);
  } catch {
    throw new ApiError({ kind: 'unavailable', code: 'SERVICE_UNAVAILABLE', service, message: `The ${serviceLabel(service)} is temporarily unavailable.` });
  }

  const headers = {};
  if (auth) {
    const token = getToken();
    if (!token) throw new ApiError({ kind: 'auth', status: 401, code: 'UNAUTHENTICATED', service, message: 'Please log in first.' });
    headers.Authorization = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetchJson(baseUrl + path, { method, body, headers, timeoutMs });
  } catch (err) {
    registry.invalidate(service); // the next call looks the service up again
    const timedOut = err.code === 'TIMEOUT';
    throw new ApiError({
      kind: timedOut ? 'timeout' : 'unavailable',
      code: timedOut ? 'TIMEOUT' : 'SERVICE_UNAVAILABLE',
      service,
      message: timedOut ? `The ${serviceLabel(service)} did not answer in time.` : `The ${serviceLabel(service)} is temporarily unavailable.`,
    });
  }

  if (res.ok) return res.data;
  const error = res.data?.error ?? {};
  if (res.status === 401 && auth) clearSession('Your session has ended. Please log in again.');
  throw new ApiError({
    status: res.status,
    code: error.code || `HTTP_${res.status}`,
    message: error.message || `Request failed (HTTP ${res.status}).`,
    details: error.details ?? null,
    service,
  });
}
