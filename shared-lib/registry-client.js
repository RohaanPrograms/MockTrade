/**
 * shared-lib/registry-client — used by every service and by the browser consumer.
 *
 *  registerAndBeat(entry)  Register with BOTH registries, then send a heartbeat to both every 10 s.
 *                          A heartbeat carries the whole entry, so a registry that restarted with an
 *                          empty list re-creates the entry within one interval (state resynchronization).
 *                          A failed write is retried after 2 s instead of 10 s, so a registry that was
 *                          starting up (or asleep on Code Engine) learns about the service quickly.
 *  shutdown()              Deregister this instance from both registries (planned shutdown: removed at
 *                          once, unless another instance of the same service is still running).
 *  lookup(name)            Primary first; the backup is asked when the primary times out, errors or
 *                          answers "not found" (ASR4, PR2 Figure 7 cases A and B). Results are cached
 *                          for 30 s, and the primary is skipped for 30 s after it fails.
 *  search(q)               Service search for the consumer. Always asks a registry (never cached), so a
 *                          removed service disappears from the results on time.
 *
 * Only uses fetch, AbortController and timers, so the same file runs in Node 22+ and in browsers.
 */
import { fetchJson } from './http.js';

export class ServiceUnavailableError extends Error {
  constructor(serviceName, reason) {
    super(`${serviceName} is not available right now (${reason})`);
    this.name = 'ServiceUnavailableError';
    this.code = 'SERVICE_UNAVAILABLE';
    this.service = serviceName;
    this.reason = reason;
  }
}

export class RegistryUnavailableError extends Error {
  constructor(cause) {
    super(`No service registry answered${cause?.message ? ` (${cause.message})` : ''}`);
    this.name = 'RegistryUnavailableError';
    this.code = 'REGISTRY_UNAVAILABLE';
    this.cause = cause;
  }
}

const trimSlash = (url) => String(url).replace(/\/+$/, '');

export function createRegistryClient({
  primaryUrl,
  backupUrl,
  serviceKey = '',
  lookupTimeoutMs = 2000,
  urlCacheTtlMs = 30_000,
  primaryDownMs = 30_000,
  heartbeatIntervalMs = 10_000,
  retryDelayMs = 2000,
  logger = console,
  now = () => Date.now(),
} = {}) {
  const registries = [
    primaryUrl && { role: 'primary', url: trimSlash(primaryUrl) },
    backupUrl && { role: 'backup', url: trimSlash(backupUrl) },
  ].filter(Boolean);
  if (registries.length === 0) throw new Error('createRegistryClient needs at least one registry URL');

  const urlCache = new Map(); // service name -> { url, at, answeredBy }
  const writeState = new Map(); // registry role -> 'ok' | 'failing' (only log changes, not every beat)
  // Identifies this process among instances of the same service (rolling updates, scale-out), so that
  // one instance deregistering does not remove the others from the registry.
  const instanceId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  let primaryDownUntil = 0;
  let lastAnsweredBy = null;
  let ownEntry = null;
  const beatTimers = new Map(); // registry role -> timer for its next heartbeat
  const inFlight = new Set(); // registration and heartbeat requests not yet answered

  // ----- failover bookkeeping -------------------------------------------------------------

  function orderedRegistries() {
    // "Primary-down memory": after the primary fails, ask the backup first for primaryDownMs,
    // so only one lookup pays the 2 s timeout (PR2 Section 8.2).
    return now() < primaryDownUntil ? [...registries].reverse() : registries;
  }

  function markAnswered(reg) {
    if (reg.role === 'primary') primaryDownUntil = 0;
  }

  function markFailed(reg) {
    if (reg.role === 'primary' && registries.length > 1) primaryDownUntil = now() + primaryDownMs;
  }

  // ----- discovery --------------------------------------------------------------------------

  async function lookup(name, { fresh = false } = {}) {
    const cached = urlCache.get(name);
    if (!fresh && cached && now() - cached.at < urlCacheTtlMs) return cached.url;

    let notFound = false;
    let lastError = null;
    for (const reg of orderedRegistries()) {
      try {
        const res = await fetchJson(`${reg.url}/services/${encodeURIComponent(name)}`, { timeoutMs: lookupTimeoutMs });
        if (res.status === 404) {
          // Case B: a freshly restarted registry answers quickly but its list may still be refilling.
          // "Not found" is not final until the other registry has been asked too.
          markAnswered(reg);
          notFound = true;
          continue;
        }
        if (!res.ok || typeof res.data?.url !== 'string') throw new Error(`HTTP ${res.status}`);
        markAnswered(reg);
        lastAnsweredBy = reg.role;
        urlCache.set(name, { url: trimSlash(res.data.url), at: now(), answeredBy: reg.role });
        return trimSlash(res.data.url);
      } catch (err) {
        // Case A: no answer within the timeout, or an error -> try the next registry.
        markFailed(reg);
        lastError = err;
      }
    }
    urlCache.delete(name);
    throw new ServiceUnavailableError(name, notFound ? 'not registered' : `no registry answered: ${lastError?.message}`);
  }

  function invalidate(name) {
    urlCache.delete(name);
  }

  async function search(query = '') {
    const lists = [];
    let lastError = null;
    for (const reg of orderedRegistries()) {
      try {
        const res = await fetchJson(`${reg.url}/services?q=${encodeURIComponent(query)}`, { timeoutMs: lookupTimeoutMs });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        markAnswered(reg);
        const warmingUp = Boolean(res.data?.warmingUp);
        lists.push({ role: reg.role, services: Array.isArray(res.data?.services) ? res.data.services : [], warmingUp });
        if (!warmingUp) break; // a registry that has been up for a full heartbeat interval has the whole list
      } catch (err) {
        markFailed(reg);
        lastError = err;
      }
    }
    if (lists.length === 0) throw new RegistryUnavailableError(lastError);

    // A registry that restarted moments ago may hold a partial list: merge it with the other one.
    const merged = new Map();
    for (const list of lists) {
      for (const service of list.services) {
        if (!merged.has(service.name)) merged.set(service.name, { ...service, listedBy: list.role });
      }
    }
    lastAnsweredBy = lists[0].role;
    return {
      services: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)),
      answeredBy: lists.map((list) => list.role),
      warmingUp: lists.every((list) => list.warmingUp),
    };
  }

  // ----- registration -------------------------------------------------------------------------

  function write(reg, method, path, body) {
    return fetchJson(`${reg.url}${path}`, {
      method,
      body,
      timeoutMs: lookupTimeoutMs,
      headers: { 'X-Service-Key': serviceKey },
    });
  }

  async function registerWith(reg) {
    const res = await write(reg, 'POST', '/services', { ...ownEntry, instanceId });
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.data?.error?.message ? `: ${res.data.error.message}` : ''}`);
  }

  async function beatWith(reg) {
    const res = await write(reg, 'PUT', `/services/${encodeURIComponent(ownEntry.name)}/heartbeat`, { ...ownEntry, instanceId });
    if (res.status === 404) return registerWith(reg);
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.data?.error?.message ? `: ${res.data.error.message}` : ''}`);
  }

  /** Resolves to true if the write succeeded. Logs only changes (ok -> failing and back), not every beat. */
  function report(reg, action, promise) {
    return promise.then(
      () => {
        if (writeState.get(reg.role) !== 'ok') logger.info(`${action} with ${reg.role} registry succeeded (${reg.url})`);
        writeState.set(reg.role, 'ok');
        return true;
      },
      (err) => {
        if (writeState.get(reg.role) !== 'failing') {
          logger.warn(`${action} with ${reg.role} registry failed: ${err.message}. Retrying every ${retryDelay() / 1000} s until it answers.`);
        }
        writeState.set(reg.role, 'failing');
        return false;
      },
    );
  }

  const retryDelay = () => Math.min(retryDelayMs, heartbeatIntervalMs);

  /** One registration or heartbeat to one registry, then schedules the next: 10 s after a success, 2 s after a failure. */
  async function writeAndReschedule(reg, action, send) {
    if (!ownEntry) return;
    const request = send(reg);
    inFlight.add(request);
    const ok = await report(reg, action, request);
    inFlight.delete(request);
    if (!ownEntry) return; // shut down meanwhile
    clearTimeout(beatTimers.get(reg.role));
    beatTimers.set(
      reg.role,
      setTimeout(() => writeAndReschedule(reg, 'Heartbeat', beatWith), ok ? heartbeatIntervalMs : retryDelay()),
    );
  }

  function stopBeating() {
    for (const timer of beatTimers.values()) clearTimeout(timer);
    beatTimers.clear();
  }

  function registerAndBeat(entry) {
    ownEntry = { ...entry };
    stopBeating();
    return Promise.all(registries.map((reg) => writeAndReschedule(reg, 'Registration', registerWith))).then(() => undefined);
  }

  async function shutdown() {
    stopBeating();
    if (!ownEntry) return;
    const { name } = ownEntry;
    ownEntry = null;
    // A heartbeat still on its way would re-create the entry after the deregistration: let it land first.
    await Promise.allSettled([...inFlight]);
    await Promise.allSettled(registries.map((reg) => write(reg, 'DELETE', `/services/${encodeURIComponent(name)}?instance=${encodeURIComponent(instanceId)}`)));
  }

  function status() {
    return {
      registries: registries.map((reg) => ({
        role: reg.role,
        url: reg.url,
        skippedUntil: reg.role === 'primary' && now() < primaryDownUntil ? new Date(primaryDownUntil).toISOString() : null,
      })),
      lastAnsweredBy,
      cachedUrls: [...urlCache].map(([name, entry]) => ({ name, url: entry.url, ageMs: now() - entry.at, answeredBy: entry.answeredBy })),
    };
  }

  return { lookup, invalidate, search, registerAndBeat, shutdown, status, registries, instanceId };
}

/**
 * Calls another service by name: look up its URL (with failover), then call it directly.
 * If the call cannot connect, the cached URL is dropped, the service is looked up again once
 * and the call is retried once (PR2 Section 8.2, "Behaviour of the URL cache").
 * Timeouts are not retried: the caller's time budget is already spent.
 */
export async function callService(registry, serviceName, path, options = {}) {
  const baseUrl = await registry.lookup(serviceName);
  try {
    return await fetchJson(baseUrl + path, options);
  } catch (err) {
    registry.invalidate(serviceName);
    if (err.code !== 'NETWORK') throw err;
    const freshUrl = await registry.lookup(serviceName, { fresh: true });
    return fetchJson(freshUrl + path, options);
  }
}
