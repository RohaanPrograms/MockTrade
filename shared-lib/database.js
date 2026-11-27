/**
 * PostgreSQL helpers for the two services that own durable data (S1 accounts, S4 portfolios).
 * The `pg` Pool class is passed in, so shared-lib itself stays dependency-free.
 *
 * - The service starts and registers even if its database is not reachable yet; it keeps retrying
 *   the schema set-up and answers 503 DATABASE_UNAVAILABLE meanwhile, instead of crash-looping.
 * - Connection settings come from one URL plus optional TLS settings, so the same code works with a
 *   local cluster, docker-compose, IBM Cloud Databases for PostgreSQL or another hosted PostgreSQL.
 */
import { ApiError } from './middleware.js';

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', '08000', '08001', '08003', '08004', '08006',
]);

export function isDatabaseConnectionError(err) {
  return CONNECTION_ERROR_CODES.has(err?.code) || /Connection terminated|timeout exceeded when trying to connect|connect ECONNREFUSED/i.test(err?.message || '');
}

function stripSslParams(url) {
  try {
    const parsed = new URL(url);
    for (const name of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'ssl']) parsed.searchParams.delete(name);
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * DATABASE_SSL: "off" | "require" | "no-verify" (unset: whatever the URL's sslmode says).
 * DATABASE_CA_CERT: PEM text or base64 PEM (IBM Cloud Databases provides `certificate_base64`).
 */
export function poolConfig(url, env = process.env) {
  const mode = (env.DATABASE_SSL || '').toLowerCase();
  let ca = env.DATABASE_CA_CERT || '';
  if (ca && !ca.includes('-----BEGIN')) ca = Buffer.from(ca, 'base64').toString('utf8');

  let ssl;
  if (['off', 'disable', 'false'].includes(mode)) ssl = false;
  else if (ca) ssl = { ca, rejectUnauthorized: true };
  else if (mode === 'no-verify') ssl = { rejectUnauthorized: false };
  else if (['require', 'true', 'verify-full'].includes(mode)) ssl = { rejectUnauthorized: true };

  return {
    connectionString: ssl === undefined ? url : stripSslParams(url),
    ...(ssl === undefined ? {} : { ssl }),
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3000,
  };
}

const unavailable = (detail) =>
  new ApiError(503, 'DATABASE_UNAVAILABLE', `The database is not reachable right now${detail ? ` (${detail})` : ''}. Please try again shortly.`);

export function createDatabase({ Pool, url, migrate, logger, retryMs = 3000, env = process.env }) {
  const pool = new Pool(poolConfig(url, env));
  pool.on('error', (err) => logger.warn(`Idle database connection error: ${err.message}`));

  let ready = false;
  let lastError = null;
  let retryTimer = null;
  let closed = false;

  const readyPromise = new Promise((resolve) => {
    const attempt = async () => {
      if (closed) return;
      try {
        await migrate(pool);
        ready = true;
        lastError = null;
        logger.info('Database ready (schema checked)');
        resolve();
      } catch (err) {
        lastError = err;
        logger.warn(`Database not ready: ${err.message}. Retrying in ${retryMs / 1000} s`);
        retryTimer = setTimeout(attempt, retryMs);
        retryTimer.unref?.();
      }
    };
    attempt();
  });

  const guard = async (work) => {
    if (!ready) throw unavailable(lastError?.message);
    try {
      return await work();
    } catch (err) {
      if (isDatabaseConnectionError(err)) throw unavailable(err.message);
      throw err;
    }
  };

  return {
    pool,
    ready: readyPromise,
    isReady: () => ready,
    lastError: () => lastError?.message ?? null,

    query: (text, params) => guard(() => pool.query(text, params)),

    /** Runs fn(client) inside BEGIN/COMMIT; any error rolls everything back. */
    transaction: (fn) =>
      guard(async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(client);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }),

    async ping() {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },

    async close() {
      closed = true;
      clearTimeout(retryTimer);
      await pool.end();
    },
  };
}
