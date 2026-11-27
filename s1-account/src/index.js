import pg from 'pg';
import {
  createDatabase,
  createLogger,
  createServiceRegistry,
  createTokenSigner,
  createTokenVerifier,
  envNumber,
  readServiceConfig,
  requireSettings,
  startService,
} from '@mocktrade/shared-lib';
import { createAccountApp } from './app.js';
import { createPgUserRepository, migrate } from './users.js';

const env = process.env;
const logger = createLogger('s1-account');
const config = readServiceConfig(env, { defaultPort: 4101 });
const databaseUrl = env.DATABASE_URL || '';
const privateKey = env.JWT_PRIVATE_KEY || '';

try {
  requireSettings({ SERVICE_KEY: config.serviceKey, JWT_PUBLIC_KEY: config.jwtPublicKey, JWT_PRIVATE_KEY: privateKey, DATABASE_URL: databaseUrl });
} catch (err) {
  logger.error(err.message);
  process.exit(1);
}

const db = createDatabase({ Pool: pg.Pool, url: databaseUrl, migrate, logger });
const registry = createServiceRegistry(config, logger);

const app = createAccountApp({
  users: createPgUserRepository(db),
  signToken: createTokenSigner(privateKey, { expiresInSeconds: envNumber(env, 'TOKEN_TTL_SECONDS', 3600) }),
  verifyToken: createTokenVerifier(config.jwtPublicKey),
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
    name: 'account-service',
    description: 'S1 User Account Service: create an account, log in and log out.',
    url: config.publicUrl,
    page: '/login',
  },
  onShutdown: () => db.close(),
});
