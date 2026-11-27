/**
 * S4 tests run against a real PostgreSQL database, because the atomic trade depends on real
 * transactions and row locks. Each run uses its own temporary schema and drops it afterwards.
 * Set TEST_DATABASE_URL (or DATABASE_URL_S4); without it the database tests are skipped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { ApiError, createDatabase, createTokenSigner, createTokenVerifier, generateRsaKeyPair, silentLogger } from '@mocktrade/shared-lib';
import { createPortfolioRepository, migrate } from '../src/portfolios.js';
import { createPortfolioApp } from '../src/app.js';
import { valuePortfolio } from '../src/valuation.js';

const BASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL_S4;
const skip = BASE_URL ? false : 'set TEST_DATABASE_URL to run the database tests';

async function adminQuery(sql) {
  const client = new pg.Client({ connectionString: BASE_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function freshDatabase() {
  const schema = `test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await adminQuery(`CREATE SCHEMA ${schema}`);
  const url = new URL(BASE_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const open = async () => {
    const db = createDatabase({ Pool: pg.Pool, url: url.toString(), migrate, logger: silentLogger });
    await db.ready;
    return db;
  };
  const db = await open();
  return {
    db,
    repo: createPortfolioRepository(db),
    open,
    async drop() {
      await db.close().catch(() => {}); // may already be closed by the restart test
      await adminQuery(`DROP SCHEMA ${schema} CASCADE`);
    },
  };
}

const order = (overrides = {}) => ({ requestId: randomUUID(), side: 'buy', ticker: 'AAPL', quantity: 10, price: 100, ...overrides });
const rejectsWith = (promise, code) => assert.rejects(promise, (err) => err instanceof ApiError && err.code === code);

test('starting balance can be set once, then only reset on purpose (S4-FR6)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  await rejectsWith(repo.createPortfolio('alice', 5000), 'PORTFOLIO_EXISTS');
  await repo.applyTrade('alice', order());
  await repo.createPortfolio('alice', 5000, { reset: true });
  const portfolio = await repo.getPortfolio('alice');
  assert.equal(portfolio.cash, 5000);
  assert.equal(portfolio.holdings.length, 0);
  assert.equal(portfolio.tradeCount, 0);
  await drop();
});

test('a buy moves cash into holdings at cost (S4-FR1, FR2, FR5)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  const result = await repo.applyTrade('alice', order({ quantity: 10, price: 123.4567 }));
  assert.equal(result.replayed, false);
  assert.equal(result.cash, 8765.433);
  await repo.applyTrade('alice', order({ quantity: 5, price: 100 }));
  const { holdings, cash } = await repo.getPortfolio('alice');
  assert.equal(cash, 8265.433);
  assert.deepEqual(holdings, [{ ticker: 'AAPL', quantity: 15, totalCost: 1734.567, averageCost: 115.6378 }]);
  await drop();
});

test('a buy without enough cash is rejected and changes nothing (S3-QR1, QR2)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 1000);
  await rejectsWith(repo.applyTrade('alice', order({ quantity: 11, price: 100 })), 'INSUFFICIENT_FUNDS');
  const portfolio = await repo.getPortfolio('alice');
  assert.equal(portfolio.cash, 1000);
  assert.equal(portfolio.holdings.length, 0);
  assert.equal(portfolio.tradeCount, 0);
  await drop();
});

test('selling more shares than you own is rejected and changes nothing (S3-FR5)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  await repo.applyTrade('alice', order({ quantity: 3 }));
  await rejectsWith(repo.applyTrade('alice', order({ side: 'sell', quantity: 4 })), 'INSUFFICIENT_SHARES');
  await rejectsWith(repo.applyTrade('alice', order({ side: 'sell', ticker: 'MSFT', quantity: 1 })), 'INSUFFICIENT_SHARES');
  const portfolio = await repo.getPortfolio('alice');
  assert.equal(portfolio.cash, 9700);
  assert.equal(portfolio.holdings[0].quantity, 3);
  await drop();
});

test('a sale records realized P/L at average cost; selling everything removes the holding', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  await repo.applyTrade('alice', order({ quantity: 10, price: 100 }));
  await repo.applyTrade('alice', order({ quantity: 10, price: 110 })); // average cost 105
  const partial = await repo.applyTrade('alice', order({ side: 'sell', quantity: 5, price: 120 }));
  assert.equal(partial.trade.realizedPL, 75); // 5 × (120 − 105)
  assert.deepEqual(partial.holding, { ticker: 'AAPL', quantity: 15, totalCost: 1575, averageCost: 105 });

  const rest = await repo.applyTrade('alice', order({ side: 'sell', quantity: 15, price: 100 }));
  assert.equal(rest.trade.realizedPL, -75); // 15 × (100 − 105)
  const portfolio = await repo.getPortfolio('alice');
  assert.equal(portfolio.holdings.length, 0);
  assert.equal(portfolio.realizedPL, 0);
  assert.equal(portfolio.cash, 10_000);
  await drop();
});

test('retrying a trade with the same request ID does not execute it twice (S3-QR5)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  const trade = order({ quantity: 10, price: 100 });
  const first = await repo.applyTrade('alice', trade);
  const retry = await repo.applyTrade('alice', trade);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.trade, first.trade);
  assert.equal((await repo.getPortfolio('alice')).cash, 9000);
  await rejectsWith(repo.applyTrade('alice', { ...trade, quantity: 99 }), 'REQUEST_ID_REUSED');
  await drop();
});

test('concurrent buys cannot overspend: check and update are one atomic step (ASR6)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  // Ten simultaneous $2,000 buys against $10,000: exactly five can succeed.
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => repo.applyTrade('alice', order({ quantity: 20, price: 100 }))));
  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  const refused = results.filter((r) => r.status === 'rejected' && r.reason.code === 'INSUFFICIENT_FUNDS').length;
  assert.equal(succeeded, 5);
  assert.equal(refused, 5);
  const portfolio = await repo.getPortfolio('alice');
  assert.equal(portfolio.cash, 0);
  assert.equal(portfolio.holdings[0].quantity, 100);
  await drop();
});

test('concurrent copies of one request execute exactly once', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  const trade = order({ quantity: 10, price: 100 });
  const results = await Promise.all(Array.from({ length: 5 }, () => repo.applyTrade('alice', trade)));
  assert.equal(results.filter((r) => !r.replayed).length, 1);
  assert.equal((await repo.getPortfolio('alice')).cash, 9000);
  await drop();
});

test('portfolio data survives a service restart (S4-QR1)', { skip }, async () => {
  const { repo, db, open, drop } = await freshDatabase();
  await repo.createPortfolio('alice', 10_000);
  await repo.applyTrade('alice', order({ quantity: 2, price: 50 }));
  await db.close(); // the service stops...
  const restarted = await open(); // ...and starts again with a new connection pool
  const portfolio = await createPortfolioRepository(restarted).getPortfolio('alice');
  assert.equal(portfolio.cash, 9900);
  assert.equal(portfolio.holdings[0].quantity, 2);
  await restarted.close();
  await drop();
});

test('valuation multiplies holdings by current prices (S4-FR4)', () => {
  const value = valuePortfolio(
    { cash: 1000, startingBalance: 5000, realizedPL: 10, tradeCount: 3, holdings: [{ ticker: 'AAPL', quantity: 10, totalCost: 2000, averageCost: 200 }] },
    { AAPL: { price: 250.5, stale: true, source: 'seed' } },
  );
  assert.equal(value.holdingsValue, 2505);
  assert.equal(value.totalValue, 3505);
  assert.equal(value.anyPriceStale, true);
});

// ----- HTTP interface ------------------------------------------------------------------------------

test('HTTP: user isolation, service-key protection and graceful S2 failure (S4-QR2, QR4)', { skip }, async () => {
  const { repo, drop } = await freshDatabase();
  const keys = generateRsaKeyPair();
  const sign = createTokenSigner(keys.privateKey);
  const alice = sign({ sub: 'alice', username: 'alice' }).token;
  const bob = sign({ sub: 'bob', username: 'bob' }).token;
  let s2Up = true;
  const quotes = {
    async getQuotes(tickers) {
      if (!s2Up) throw new ApiError(503, 'STOCK_DATA_UNAVAILABLE', 'Stock data is unavailable right now.');
      return Object.fromEntries(tickers.map((t) => [t, { price: 150, stale: false, source: 'alpha-vantage' }]));
    },
  };
  const app = createPortfolioApp({ portfolios: repo, quotes, verifyToken: createTokenVerifier(keys.publicKey), serviceKey: 'svc-key', logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { token, key, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(key ? { 'X-Service-Key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  assert.equal((await call('POST', '/portfolios', { token: alice, body: { startingBalance: 50 } })).status, 400);
  assert.equal((await call('POST', '/portfolios', { token: alice, body: { startingBalance: 10_000 } })).status, 201);
  assert.equal((await call('GET', '/portfolios/me')).status, 401);
  assert.equal((await call('GET', '/portfolios/me', { token: bob })).status, 404, "bob cannot see alice's portfolio");

  const tradeBody = { requestId: randomUUID(), side: 'buy', ticker: 'aapl', quantity: 10, price: 100 };
  assert.equal((await call('POST', '/internal/portfolios/alice/trades', { body: tradeBody })).status, 401, 'no service key');
  assert.equal((await call('POST', '/internal/portfolios/alice/trades', { key: 'wrong', body: tradeBody })).status, 401);
  assert.equal((await call('POST', '/internal/portfolios/alice/trades', { key: 'svc-key', body: tradeBody })).status, 201);

  const value = await call('GET', '/portfolios/me/value', { token: alice });
  assert.equal(value.body.totalValue, 9000 + 1500);

  s2Up = false;
  const failed = await call('GET', '/portfolios/me/value', { token: alice });
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error.code, 'STOCK_DATA_UNAVAILABLE');
  assert.equal((await call('GET', '/portfolios/me', { token: alice })).status, 200, 'holdings still work without S2');

  server.close();
  await drop();
});
