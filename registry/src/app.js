import express from 'express';
import { applyCommonMiddleware, finishApp, requireServiceKey, sendError } from '@mocktrade/shared-lib';
import { createStore, DEFAULT_INSTANCE, validateEntry, validInstanceId } from './store.js';
import { createEventHub } from './events.js';
import { dashboardHtml } from './dashboard.js';

/**
 * Registry REST interface (PR2 Section 5.2):
 *   POST   /services                   register name, description, URL and page   (service key)
 *   PUT    /services/:name/heartbeat   refresh, or re-create after a restart      (service key)
 *   DELETE /services/:name?instance=   deregister one instance (or the service)   (service key)
 *   GET    /services?q=term            search: name, description, URL             (public)
 *   GET    /services/:name             look up one service, or 404                (public)
 *   GET    /events                     live change notifications (SSE pub/sub)    (public)
 *   GET    /health, GET /              status for operators and the demo
 */
export function createRegistryApp({ role, serviceKey, expiryMs = 30_000, warmupMs = 15_000, allowedOrigins = '*', logger, now = () => Date.now() }) {
  const startedAt = now();
  const store = createStore({ expiryMs, now });
  const events = createEventHub();
  const app = express();

  // Heartbeats and lookups are constant background traffic; the explicit change logs below say what matters.
  applyCommonMiddleware(app, express, { logger, allowedOrigins, skipLog: (req) => req.method === 'GET' || req.method === 'PUT' });

  // A registry that started less than one heartbeat interval ago may not have heard from every service yet.
  const info = () => ({ role, uptimeMs: now() - startedAt, warmingUp: now() - startedAt < warmupMs });
  const requireKey = requireServiceKey(serviceKey);

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: `registry-${role}`, ...info(), expiryMs, liveServices: store.size(), subscribers: events.count() });
  });

  app.get('/', (req, res) => {
    res.type('html').send(dashboardHtml(role));
  });

  app.get('/services', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    res.json({ ...info(), query, services: store.search(query) });
  });

  app.get('/services/:name', (req, res) => {
    const entry = store.get(req.params.name);
    if (!entry) return sendError(res, 404, 'NOT_FOUND', `No running service called "${req.params.name}"`);
    res.json(entry);
  });

  app.get('/events', (req, res) => {
    events.subscribe(req, res, { ...info(), services: store.search('') });
  });

  app.post('/services', requireKey, (req, res) => {
    const { entry, instanceId, errors } = validateEntry(req.body);
    if (errors) return sendError(res, 400, 'INVALID_ENTRY', errors.join('; '));
    const result = store.upsert(entry, instanceId);
    if (result.created) {
      logger.info(`Registered ${entry.name} at ${entry.url}`);
      events.publish('service-registered', { service: result.entry, reason: 'register' });
    }
    res.status(result.created ? 201 : 200).json(result.entry);
  });

  app.put('/services/:name/heartbeat', requireKey, (req, res) => {
    const { name } = req.params;
    let entry = null;
    let instanceId = req.body?.instanceId ?? DEFAULT_INSTANCE;
    if (req.body?.url) {
      const validated = validateEntry(req.body, name);
      if (validated.errors) return sendError(res, 400, 'INVALID_ENTRY', validated.errors.join('; '));
      ({ entry, instanceId } = validated);
    } else if (!validInstanceId(instanceId)) {
      return sendError(res, 400, 'INVALID_ENTRY', 'instanceId must be 1-64 letters, digits, dashes or underscores');
    }
    const result = store.heartbeat(name, instanceId, entry);
    if (!result) return sendError(res, 404, 'NOT_FOUND', `${name} is not registered; register it first`);
    if (result.created) {
      logger.info(`Re-created ${name} from its heartbeat (${entry.url})`);
      events.publish('service-registered', { service: result.entry, reason: 'heartbeat' });
    }
    res.status(result.created ? 201 : 200).json(result.entry);
  });

  // ?instance=<id> removes one instance; without it the whole service is removed.
  app.delete('/services/:name', requireKey, (req, res) => {
    const { name } = req.params;
    const instanceId = typeof req.query.instance === 'string' ? req.query.instance : null;
    if (instanceId !== null && !validInstanceId(instanceId)) return sendError(res, 400, 'INVALID_INSTANCE', 'Invalid instance ID');
    const { removed, remaining } = store.remove(name, instanceId);
    if (removed) {
      logger.info(`Deregistered ${name}`);
      events.publish('service-deregistered', { name, reason: 'deregister' });
    } else if (remaining > 0) {
      logger.info(`One instance of ${name} deregistered; ${remaining} still running`);
    }
    res.status(204).end(); // idempotent: deregistering twice is fine
  });

  finishApp(app, logger);

  const sweeper = setInterval(() => {
    for (const name of store.sweep()) {
      logger.warn(`Removed ${name}: no heartbeat for ${expiryMs / 1000} s`);
      events.publish('service-expired', { name, reason: 'heartbeat-timeout' });
    }
  }, 1000);
  sweeper.unref();

  return {
    app,
    store,
    events,
    close() {
      clearInterval(sweeper);
      events.close();
    },
  };
}
