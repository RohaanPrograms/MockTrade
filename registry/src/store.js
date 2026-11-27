/**
 * In-memory inventory of running services (REG-FR1 to REG-FR5).
 *
 * Each service can have several instances (for example during a Code Engine rolling update, when the
 * new revision starts before the old one stops, or when a service is scaled out). Every instance
 * registers and sends heartbeats under its own instance ID. A service stays listed while ANY of its
 * instances is alive, so one instance shutting down does not hide the others.
 *
 * Expiry is checked when answering (REG-QR1): an instance whose last heartbeat is older than
 * expiryMs is ignored, so "a crashed service disappears within 30 s" is exact. sweep() only tidies
 * memory and reports services whose last instance expired, so subscribers can be told.
 *
 * The list lives in memory on purpose (PR2 Section 6): a restarted registry starts empty and is
 * refilled by the next round of heartbeats, because every heartbeat carries the whole entry.
 */
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
const INSTANCE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const DEFAULT_INSTANCE = 'default';

export function validateEntry(input, nameFromPath) {
  const errors = [];
  const name = nameFromPath ?? input?.name;
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) errors.push('name must be 2-63 lowercase letters, digits or hyphens');
  if (nameFromPath && input?.name && input.name !== nameFromPath) errors.push('name in the body does not match the URL');

  let url = null;
  try {
    const parsed = new URL(input?.url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') url = String(input.url).replace(/\/+$/, '');
  } catch {
    // reported below
  }
  if (!url) errors.push('url must be an http or https URL');

  const description = input?.description ?? '';
  if (typeof description !== 'string' || description.length > 300) errors.push('description must be text of at most 300 characters');

  const page = input?.page ?? null;
  if (page !== null && (typeof page !== 'string' || !page.startsWith('/') || page.length > 100)) errors.push('page must be a path such as /stocks');

  const instanceId = input?.instanceId ?? DEFAULT_INSTANCE;
  if (typeof instanceId !== 'string' || !INSTANCE_PATTERN.test(instanceId)) errors.push('instanceId must be 1-64 letters, digits, dashes or underscores');

  if (errors.length > 0) return { errors };
  return { entry: { name, description: description.trim(), url, page }, instanceId };
}

export const validInstanceId = (value) => typeof value === 'string' && INSTANCE_PATTERN.test(value);

export function createStore({ expiryMs = 30_000, now = () => Date.now() } = {}) {
  const entries = new Map(); // name -> { name, description, url, page, registeredAt, instances: Map<instanceId, lastHeartbeat> }

  const liveInstances = (entry) => [...entry.instances.values()].filter((t) => now() - t <= expiryMs);
  const isLive = (entry) => liveInstances(entry).length > 0;
  const lastHeartbeat = (entry) => Math.max(...entry.instances.values());

  const view = (entry) => ({
    name: entry.name,
    description: entry.description,
    url: entry.url,
    page: entry.page,
    registeredAt: new Date(entry.registeredAt).toISOString(),
    lastHeartbeat: new Date(lastHeartbeat(entry)).toISOString(),
    secondsSinceHeartbeat: Math.round((now() - lastHeartbeat(entry)) / 1000),
    instances: liveInstances(entry).length,
  });

  function dropExpiredInstances(entry) {
    for (const [id, time] of entry.instances) if (now() - time > expiryMs) entry.instances.delete(id);
  }

  /** Register (or re-register) one instance of a service. created = the service was not listed before. */
  function upsert(entry, instanceId = DEFAULT_INSTANCE) {
    const existing = entries.get(entry.name);
    if (existing && isLive(existing)) {
      dropExpiredInstances(existing);
      existing.instances.set(instanceId, now());
      Object.assign(existing, { description: entry.description, url: entry.url, page: entry.page });
      return { created: false, entry: view(existing) };
    }
    const stored = { ...entry, registeredAt: now(), instances: new Map([[instanceId, now()]]) };
    entries.set(entry.name, stored);
    return { created: true, entry: view(stored) };
  }

  return {
    upsert,

    /**
     * Refresh an instance, or re-create the entry from the heartbeat body after a registry restart
     * (REG-FR3). Returns null when the service is unknown and the heartbeat carries no entry.
     */
    heartbeat(name, instanceId = DEFAULT_INSTANCE, entry = null) {
      const existing = entries.get(name);
      if (existing && isLive(existing)) {
        existing.instances.set(instanceId, now());
        if (entry) Object.assign(existing, { description: entry.description, url: entry.url, page: entry.page });
        return { created: false, entry: view(existing) };
      }
      return entry ? upsert(entry, instanceId) : null;
    },

    /**
     * Deregister one instance (or, with no instance ID, the whole service).
     * removed = the service is no longer listed because of this call.
     */
    remove(name, instanceId = null) {
      const existing = entries.get(name);
      if (!existing) return { removed: false, remaining: 0 };
      const wasLive = isLive(existing);
      if (instanceId === null) existing.instances.clear();
      else existing.instances.delete(instanceId);
      if (isLive(existing)) return { removed: false, remaining: liveInstances(existing).length };
      entries.delete(name);
      return { removed: wasLive, remaining: 0 };
    },

    get(name) {
      const entry = entries.get(name);
      return entry && isLive(entry) ? view(entry) : null;
    },

    /** Case-insensitive match on name or description; an empty query lists every live service. */
    search(query = '') {
      const q = query.trim().toLowerCase();
      return [...entries.values()]
        .filter(isLive)
        .filter((entry) => !q || entry.name.toLowerCase().includes(q) || entry.description.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(view);
    },

    /** Drops expired instances; returns the names of services whose last instance expired. */
    sweep() {
      const expired = [];
      for (const [name, entry] of entries) {
        dropExpiredInstances(entry);
        if (entry.instances.size === 0) {
          entries.delete(name);
          expired.push(name);
        }
      }
      return expired;
    },

    size() {
      return [...entries.values()].filter(isLive).length;
    },
  };
}
