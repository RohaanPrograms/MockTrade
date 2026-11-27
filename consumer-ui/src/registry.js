/**
 * The browser uses the same shared-lib registry client as the services: lookups ask the primary
 * first and fail over to the backup on a timeout, an error or "not found" (ASR4, CON-QR1).
 */
import { createRegistryClient } from '@mocktrade/shared-lib/registry-client';
import { config } from './config.js';
import { isActive, subscribeToWake, wakeEnabled, whenAwake } from './wake.js';

const client = createRegistryClient({
  primaryUrl: config.registries[0],
  backupUrl: config.registries[1],
  lookupTimeoutMs: config.lookupTimeoutMs,
  logger: console,
});

// On Code Engine the registries and services may be waking up from zero instances: lookups and
// searches wait for the wake that is in progress (see wake.js). Without wake mode they run at once.
export const registry = {
  ...client,
  lookup: async (...args) => {
    await whenAwake();
    return client.lookup(...args);
  },
  search: async (...args) => {
    await whenAwake();
    return client.search(...args);
  },
};

const EVENT_TYPES = ['service-registered', 'service-deregistered', 'service-expired'];

/**
 * Publish-subscribe: listens to both registries' change events (Server-Sent Events). The browser
 * reconnects by itself if a registry restarts. In wake mode the streams are closed while the person
 * is away (an open stream would keep the registries running) and reopened when they come back.
 * Returns an unsubscribe function.
 */
export function subscribeToRegistryEvents({ onEvent, onConnection }) {
  let sources = [];
  const open = () => {
    if (sources.length === 0) sources = config.registries.map(connect);
  };
  const close = () => {
    if (sources.length === 0) return;
    sources.forEach((source) => source.close());
    sources = [];
    config.registries.forEach((_, index) => onConnection?.(index === 0 ? 'primary' : 'backup', false));
  };
  const stopWatching = wakeEnabled ? subscribeToWake(() => (isActive() ? open() : close())) : () => {};
  if (isActive()) open();
  return () => {
    stopWatching();
    sources.forEach((source) => source.close());
    sources = [];
  };

  function connect(url, index) {
    const role = index === 0 ? 'primary' : 'backup';
    const source = new EventSource(`${url}/events`);
    source.addEventListener('hello', () => onConnection?.(role, true));
    source.onopen = () => onConnection?.(role, true);
    source.onerror = () => onConnection?.(role, false);
    for (const type of EVENT_TYPES) {
      source.addEventListener(type, (event) => {
        let data = {};
        try {
          data = JSON.parse(event.data);
        } catch {
          // ignore malformed events
        }
        onEvent?.({ type, role, name: data.name ?? data.service?.name, at: new Date() });
      });
    }
    return source;
  }
}
