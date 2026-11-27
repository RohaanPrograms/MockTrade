/**
 * The browser uses the same shared-lib registry client as the services: lookups ask the primary
 * first and fail over to the backup on a timeout, an error or "not found" (ASR4, CON-QR1).
 */
import { createRegistryClient } from '@mocktrade/shared-lib/registry-client';
import { config } from './config.js';

export const registry = createRegistryClient({
  primaryUrl: config.registries[0],
  backupUrl: config.registries[1],
  lookupTimeoutMs: config.lookupTimeoutMs,
  logger: console,
});

const EVENT_TYPES = ['service-registered', 'service-deregistered', 'service-expired'];

/**
 * Publish-subscribe: listens to both registries' change events (Server-Sent Events). The browser
 * reconnects by itself if a registry restarts. Returns an unsubscribe function.
 */
export function subscribeToRegistryEvents({ onEvent, onConnection }) {
  const sources = config.registries.map((url, index) => {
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
  });
  return () => sources.forEach((source) => source.close());
}
