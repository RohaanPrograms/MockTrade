import {
  createLogger,
  createServiceRegistry,
  createTokenVerifier,
  envNumber,
  readServiceConfig,
  requireSettings,
  startService,
} from '@mocktrade/shared-lib';
import { createAnalyticsApp } from './app.js';
import { createPortfolioClient } from './portfolioClient.js';

const env = process.env;
const logger = createLogger('s5-analytics');
const config = readServiceConfig(env, { defaultPort: 4105 });

try {
  requireSettings({ SERVICE_KEY: config.serviceKey, JWT_PUBLIC_KEY: config.jwtPublicKey });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const registry = createServiceRegistry(config, logger);

const app = createAnalyticsApp({
  portfolioClient: createPortfolioClient({ registry, timeoutMs: envNumber(env, 'S4_TIMEOUT_MS', 2500) }),
  verifyToken: createTokenVerifier(config.jwtPublicKey),
  allowedOrigins: config.allowedOrigins,
  logger,
});

await startService({
  app,
  config,
  registry,
  logger,
  entry: {
    name: 'analytics-service',
    description: 'S5 Performance Analytics Service: gains, losses and percentage return on your simulated investments.',
    url: config.publicUrl,
    page: '/analytics',
  },
});
