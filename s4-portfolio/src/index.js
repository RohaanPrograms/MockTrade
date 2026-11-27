import pg from 'pg';
import {
  createDatabase,
  createLogger,
  createServiceRegistry,
  createTokenVerifier,
  envNumber,
  readServiceConfig,
  requireSettings,
  startService,
} from '@mocktrade/shared-lib';
import { createPortfolioApp } from './app.js';
import { createPortfolioRepository, migrate } from './portfolios.js';
import { createStockClient } from './stockClient.js';

const env = process.env;
const logger = createLogger('s4-portfolio');
const config = readServiceConfig(env, { defaultPort: 4104 });
const databaseUrl = env.DATABASE_URL || '';

try {
  requireSettings({ SERVICE_KEY: config.serviceKey, JWT_PUBLIC_KEY: config.jwtPublicKey, DATABASE_URL: databaseUrl });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const db = createDatabase({ Pool: pg.Pool, url: databaseUrl, migrate, logger });
const registry = createServiceRegistry(config, logger);

const app = createPortfolioApp({
  portfolios: createPortfolioRepository(db),
  quotes: createStockClient({ registry, timeoutMs: envNumber(env, 'S2_TIMEOUT_MS', 2000) }),
  verifyToken: createTokenVerifier(config.jwtPublicKey),
  serviceKey: config.serviceKey,
  allowedOrigins: config.allowedOrigins,
  logger,
  health: async () => ({ database: (await db.ping()) ? 'up' : 'down' }),
});

await startService({
  app,
  config,
  registry,
  logger,
  entry: {
    name: 'portfolio-service',
    description: 'S4 Portfolio Service: set your starting balance and see your virtual cash, holdings, trades and portfolio value.',
    url: config.publicUrl,
    page: '/portfolio',
  },
  onShutdown: () => db.close(),
});
