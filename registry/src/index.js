import { createLogger, envNumber, requireSettings } from '@mocktrade/shared-lib';
import { createRegistryApp } from './app.js';

// Same code for both registries; REGISTRY_ROLE chooses primary or backup (PR2 Section 4.4).
const env = process.env;
const role = env.REGISTRY_ROLE === 'backup' ? 'backup' : 'primary';
const logger = createLogger(`registry-${role}`);

const config = {
  role,
  port: envNumber(env, 'PORT', role === 'primary' ? 4000 : 4001),
  serviceKey: env.SERVICE_KEY || '',
  expiryMs: envNumber(env, 'EXPIRY_MS', 30_000),
  warmupMs: envNumber(env, 'WARMUP_MS', 15_000),
  allowedOrigins: env.ALLOWED_ORIGINS || '*',
};

try {
  requireSettings({ SERVICE_KEY: config.serviceKey });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const { app, close } = createRegistryApp({ ...config, logger });
const server = app.listen(config.port, () => {
  logger.info(`${role} registry listening on port ${config.port}; entries expire ${config.expiryMs / 1000} s after their last heartbeat`);
});

function stop(signal) {
  logger.info(`${signal} received: stopping (the in-memory list is lost; heartbeats rebuild it after a restart)`);
  close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
