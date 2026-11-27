import { readFileSync } from 'node:fs';
import { createLogger, createServiceRegistry, envNumber, readServiceConfig, requireSettings, startService } from '@mocktrade/shared-lib';
import { createAlphaVantageProvider } from './providers/alphaVantage.js';
import { createQuota } from './quota.js';
import { createStockService } from './stockService.js';
import { createStockApp } from './app.js';

const env = process.env;
const logger = createLogger('s2-stock');
const config = readServiceConfig(env, { defaultPort: 4102 });

try {
  requireSettings({ SERVICE_KEY: config.serviceKey });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const apiKey = env.ALPHA_VANTAGE_API_KEY || '';
if (!apiKey) logger.warn('ALPHA_VANTAGE_API_KEY is not set: serving seeded prices only (marked as out of date)');

const seedPath = env.SEED_FILE || new URL('../seed/stocks.json', import.meta.url);
const seed = JSON.parse(readFileSync(seedPath, 'utf8'));

const stocks = createStockService({
  provider: apiKey ? createAlphaVantageProvider({ apiKey, timeoutMs: envNumber(env, 'AV_HARD_TIMEOUT_MS', 5000) }) : null,
  quota: createQuota({ perMinute: envNumber(env, 'AV_PER_MINUTE_LIMIT', 5), perDay: envNumber(env, 'AV_DAILY_LIMIT', 25) }),
  seed,
  priceTtlMs: envNumber(env, 'PRICE_CACHE_TTL_MS', 3_600_000),
  quoteDeadlineMs: envNumber(env, 'AV_TIMEOUT_MS', 800),
  detailDeadlineMs: envNumber(env, 'AV_DETAIL_TIMEOUT_MS', 2500),
  logger,
});

const app = createStockApp({ stocks, logger, allowedOrigins: config.allowedOrigins });

await startService({
  app,
  config,
  registry: createServiceRegistry(config, logger),
  logger,
  entry: {
    name: 'stock-service',
    description: 'S2 Stock Information Service: search stocks by ticker and see company details and prices.',
    url: config.publicUrl,
    page: '/stocks',
  },
});
