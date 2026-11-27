/**
 * Start-up code shared by every service: read configuration, listen, register with both
 * registries, send heartbeats, and deregister on SIGTERM/SIGINT. Code Engine sends SIGTERM
 * before it stops an app, so a planned shutdown disappears from discovery immediately;
 * a crash is removed by the registries' 30 s heartbeat expiry instead (PR2 Section 6.4).
 */
import { createRegistryClient } from './registry-client.js';
import { cors, errorHandler, notFound, requestLogger } from './middleware.js';

export function envNumber(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function resolvePublicUrl(env, port) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/+$/, '');
  // Code Engine injects these variables into every app: the public URL is https://$CE_APP.$CE_SUBDOMAIN.$CE_DOMAIN
  if (env.CE_APP && env.CE_SUBDOMAIN && env.CE_DOMAIN) return `https://${env.CE_APP}.${env.CE_SUBDOMAIN}.${env.CE_DOMAIN}`;
  return `http://localhost:${port}`;
}

/** Settings every service shares. Timing values are the PR2 design targets and can be tuned per deployment. */
export function readServiceConfig(env = process.env, { defaultPort = 8080 } = {}) {
  const port = envNumber(env, 'PORT', defaultPort);
  return {
    port,
    publicUrl: resolvePublicUrl(env, port),
    registryPrimaryUrl: env.REGISTRY_PRIMARY_URL || 'http://localhost:4000',
    registryBackupUrl: env.REGISTRY_BACKUP_URL === undefined ? 'http://localhost:4001' : env.REGISTRY_BACKUP_URL,
    serviceKey: env.SERVICE_KEY || '',
    jwtPublicKey: env.JWT_PUBLIC_KEY || '',
    allowedOrigins: env.ALLOWED_ORIGINS || '*',
    heartbeatIntervalMs: envNumber(env, 'HEARTBEAT_INTERVAL_MS', 10_000),
    registryRetryMs: envNumber(env, 'REGISTRY_RETRY_MS', 2000),
    lookupTimeoutMs: envNumber(env, 'LOOKUP_TIMEOUT_MS', 2000),
    urlCacheTtlMs: envNumber(env, 'URL_CACHE_TTL_MS', 30_000),
    primaryDownMs: envNumber(env, 'PRIMARY_DOWN_MS', 30_000),
  };
}

/** Fails fast with a readable message when required settings are missing. */
export function requireSettings(settings) {
  const missing = Object.entries(settings).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}. For local development run "npm run setup" in the repository root.`);
  }
}

export function createServiceRegistry(config, logger) {
  return createRegistryClient({
    primaryUrl: config.registryPrimaryUrl,
    backupUrl: config.registryBackupUrl,
    serviceKey: config.serviceKey,
    lookupTimeoutMs: config.lookupTimeoutMs,
    urlCacheTtlMs: config.urlCacheTtlMs,
    primaryDownMs: config.primaryDownMs,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    retryDelayMs: config.registryRetryMs,
    logger,
  });
}

/** Middleware every service uses, in the right order. Call finishApp() after adding routes. */
export function applyCommonMiddleware(app, express, { logger, allowedOrigins = '*', skipLog } = {}) {
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(cors(allowedOrigins));
  app.use(express.json({ limit: '32kb' }));
  if (logger) app.use(requestLogger(logger, skipLog ?? ((req) => req.path === '/health')));
}

export function finishApp(app, logger) {
  app.use(notFound);
  app.use(errorHandler(logger));
}

export async function startService({ app, entry, config, registry, logger, onShutdown = async () => {} }) {
  const server = await new Promise((resolve, reject) => {
    const listening = app.listen(config.port, () => resolve(listening));
    listening.once('error', reject);
  });
  logger.info(`Listening on port ${config.port}; registering as "${entry.name}" at ${entry.url}`);
  registry.registerAndBeat(entry);

  let stopping = false;
  async function stop(signal) {
    if (stopping) return;
    stopping = true;
    logger.info(`${signal} received: deregistering from both registries, then stopping`);
    const forceExit = setTimeout(() => process.exit(1), 8000);
    forceExit.unref();
    try {
      await registry.shutdown();
    } catch (err) {
      logger.warn(`Deregistration failed: ${err.message}`);
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(() => {
        server.closeAllConnections?.();
        resolve();
      }, 1500).unref();
    });
    try {
      await onShutdown();
    } catch (err) {
      logger.warn(`Shutdown hook failed: ${err.message}`);
    }
    logger.info('Stopped');
    process.exit(0);
  }
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
  return { server, stop };
}
