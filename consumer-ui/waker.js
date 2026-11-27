/**
 * Wakes MockTrade's components when they run on IBM Cloud Code Engine with scale-to-zero: every app
 * stops when nobody is using MockTrade, so an idle deployment costs nothing. Code Engine starts an app
 * again when a request reaches it, and that is all a wake does.
 *
 * The browser calls GET /api/wake when the web app opens, when the person comes back to it, and every
 * 45 s while they are using it (which keeps the apps from scaling to zero mid-session). One wake:
 *   1. GET /health on both registries and every service, in parallel (each request starts its app);
 *   2. wait until every service that answered is listed by a registry again: a service registers
 *      itself as soon as it starts, so this takes a second or two.
 * Discovery itself is unchanged: the web app still finds every service through the registry, and a
 * service that is stopped (deleted) is not listed even though it is on the wake list.
 *
 * Calls are coalesced and at most one wake runs per `minIntervalMs`, so the public endpoint cannot be
 * used to multiply traffic to the services.
 */
const trim = (url) => url.replace(/\/+$/, '');
const list = (value) =>
  String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * The components to wake, from WAKE_URLS (base URLs) or WAKE_APPS (Code Engine app names, turned into
 * URLs with the CE_SUBDOMAIN and CE_DOMAIN variables Code Engine gives every app). Empty = no wake mode.
 */
export function wakeTargetsFrom(env) {
  if (env.WAKE_URLS) return list(env.WAKE_URLS).map(trim);
  if (env.WAKE_APPS && env.CE_SUBDOMAIN && env.CE_DOMAIN) {
    return list(env.WAKE_APPS).map((app) => `https://${app}.${env.CE_SUBDOMAIN}.${env.CE_DOMAIN}`);
  }
  return [];
}

export function createWaker({
  registries,
  targets,
  minIntervalMs = 20_000,
  pingTimeoutMs = 25_000,
  registrationWaitMs = 10_000,
  pollMs = 500,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  log = () => {},
}) {
  const registryUrls = registries.map(trim);
  const urls = [...new Set([...registryUrls, ...targets.map(trim)])];
  let inFlight = null;
  let last = null; // { at, result }

  async function ping(url) {
    const started = now();
    try {
      const res = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(pingTimeoutMs), headers: { accept: 'application/json' } });
      const body = await res.json().catch(() => null);
      return { url, ok: res.ok, name: typeof body?.service === 'string' ? body.service : null, ms: now() - started };
    } catch (err) {
      return { url, ok: false, name: null, ms: now() - started, error: err?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
    }
  }

  /** Names listed by the first registry that answers. */
  async function listedNames() {
    for (const url of registryUrls) {
      try {
        const res = await fetchImpl(`${url}/services`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) continue;
        const body = await res.json();
        return new Set((body.services ?? []).map((service) => service.name));
      } catch {
        // try the next registry
      }
    }
    return new Set();
  }

  async function wakeAll() {
    const started = now();
    const components = await Promise.all(urls.map(ping));
    const expected = components.filter((c) => c.ok && c.name && !registryUrls.includes(c.url)).map((c) => c.name);
    const deadline = now() + registrationWaitMs;
    let missing = expected;
    while (missing.length > 0) {
      const listed = await listedNames();
      missing = expected.filter((name) => !listed.has(name));
      if (missing.length === 0 || now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    const result = {
      awake: components.filter((c) => c.ok).length,
      total: components.length,
      ms: now() - started,
      notYetRegistered: missing,
      components,
    };
    if (result.ms > 1500 || result.awake < result.total) {
      log(`Wake: ${result.awake} of ${result.total} components answered in ${result.ms} ms${missing.length ? `; not registered yet: ${missing.join(', ')}` : ''}`);
    }
    return result;
  }

  return function wake() {
    if (inFlight) return inFlight;
    if (last && now() - last.at < minIntervalMs) return Promise.resolve({ ...last.result, cached: true });
    inFlight = wakeAll().then((result) => {
      last = { at: now(), result };
      inFlight = null;
      return result;
    });
    return inFlight;
  };
}
