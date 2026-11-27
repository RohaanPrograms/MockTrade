import {
  createLogger,
  createServiceRegistry,
  createTokenVerifier,
  envNumber,
  readServiceConfig,
  requireSettings,
  startService,
} from '@mocktrade/shared-lib';
import { createTradingApp } from './app.js';
import { createPortfolioClient, createStockClient } from './clients.js';

const env = process.env;
const logger = createLogger('s3-trading');
const config = readServiceConfig(env, { defaultPort: 4103 });

try {
  requireSettings({ SERVICE_KEY: config.serviceKey, JWT_PUBLIC_KEY: config.jwtPublicKey });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const registry = createServiceRegistry(config, logger);

const app = createTradingApp({
  stockClient: createStockClient({ registry, timeoutMs: envNumber(env, 'S2_TIMEOUT_MS', 1000) }),
  portfolioClient: createPortfolioClient({ registry, serviceKey: config.serviceKey, timeoutMs: envNumber(env, 'S4_TIMEOUT_MS', 1500) }),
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
    name: 'trading-service',
    description: 'S3 Trading Service: buy and sell shares with your virtual cash.',
    url: config.publicUrl,
    page: '/trade',
  },
});
