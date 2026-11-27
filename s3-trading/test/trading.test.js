/**
 * S3 tests use small fake S2, S4 and registry servers, so every dependency failure can be staged:
 * not registered, too slow, rejecting, or down.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRegistryClient, createTokenSigner, createTokenVerifier, generateRsaKeyPair, silentLogger } from '@mocktrade/shared-lib';
import { createTradingApp } from '../src/app.js';
import { createPortfolioClient, createStockClient } from '../src/clients.js';

const keys = generateRsaKeyPair();
const token = createTokenSigner(keys.privateKey)({ sub: 'user-1', username: 'alice' }).token;

function fakeServer(handler) {
  return new Promise((resolve) => {
    const calls = [];
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const call = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      calls.push(call);
      const reply = await handler(call);
      if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        calls,
        close: () => {
          server.closeAllConnections();
          return new Promise((r) => server.close(r));
        },
      }),
    );
  });
}

/** Starts S3 with fake S2/S4 behaviours. `s2`/`s4` are handlers, or null for "not registered". */
async function setup({ s2, s4 }) {
  const stock = s2 && (await fakeServer(s2));
  const portfolio = s4 && (await fakeServer(s4));
  const urls = { 'stock-service': stock?.url, 'portfolio-service': portfolio?.url };
  const registryServer = await fakeServer((call) => {
    const name = call.url.split('/').pop();
    return urls[name] ? { status: 200, body: { name, url: urls[name] } } : { status: 404, body: {} };
  });
  const registry = createRegistryClient({ primaryUrl: registryServer.url, logger: silentLogger });
  const app = createTradingApp({
    stockClient: createStockClient({ registry, timeoutMs: 100 }),
    portfolioClient: createPortfolioClient({ registry, serviceKey: 'svc-key', timeoutMs: 150 }),
    verifyToken: createTokenVerifier(keys.publicKey),
    logger: silentLogger,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const trade = async (body, auth = token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/trades`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return {
    trade,
    stock,
    portfolio,
    close: async () => {
      server.close();
      await Promise.all([stock?.close(), portfolio?.close(), registryServer.close()]);
    },
  };
}

const order = { side: 'buy', ticker: 'aapl', quantity: 5, requestId: 'req-12345678' };
const priceOk = () => ({ status: 200, body: { symbol: 'AAPL', price: 200, stale: false, source: 'alpha-vantage' } });
const applied = (call) => ({ status: 201, body: { replayed: false, trade: { ...call.body, total: call.body.price * call.body.quantity }, cash: 9000 } });

test('only logged-in users can trade (S3-QR3)', async () => {
  const s = await setup({ s2: priceOk, s4: applied });
  assert.equal((await s.trade(order, null)).status, 401);
  assert.equal((await s.trade(order, `${token}tampered`)).status, 401);
  assert.equal(s.stock.calls.length, 0);
  await s.close();
});

test('a trade gets its price from S2, then S4 applies it with the user ID, request ID and service key (S3-FR1, FR4, FR6)', async () => {
  const s = await setup({ s2: priceOk, s4: applied });
  const res = await s.trade(order);
  assert.equal(res.status, 201);
  assert.equal(res.body.quote.price, 200);
  assert.equal(s.stock.calls[0].url, '/stocks/AAPL/quote');
  const sent = s.portfolio.calls[0];
  assert.equal(sent.url, '/internal/portfolios/user-1/trades', 'user ID comes from the verified token');
  assert.equal(sent.headers['x-service-key'], 'svc-key');
  assert.deepEqual(sent.body, { side: 'buy', ticker: 'AAPL', quantity: 5, requestId: 'req-12345678', price: 200, priceStale: false });
  await s.close();
});

test('order input is validated before any service is called', async () => {
  const s = await setup({ s2: priceOk, s4: applied });
  assert.equal((await s.trade({ ...order, side: 'hold' })).body.error.code, 'INVALID_SIDE');
  assert.equal((await s.trade({ ...order, quantity: 1.5 })).body.error.code, 'INVALID_QUANTITY');
  assert.equal((await s.trade({ ...order, quantity: -3 })).body.error.code, 'INVALID_QUANTITY');
  assert.equal((await s.trade({ ...order, ticker: '$$$' })).body.error.code, 'INVALID_TICKER');
  assert.equal(s.stock.calls.length, 0);
  await s.close();
});

test('S2 not registered: clear failure and S4 is never called (S3-QR4)', async () => {
  const s = await setup({ s2: null, s4: applied });
  const res = await s.trade(order);
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'STOCK_SERVICE_UNAVAILABLE');
  assert.equal(s.portfolio.calls.length, 0);
  await s.close();
});

test('S2 too slow: the trade fails within its time budget instead of hanging', async () => {
  const s = await setup({ s2: () => ({ ...priceOk(), delayMs: 400 }), s4: applied });
  const started = Date.now();
  const res = await s.trade(order);
  assert.equal(res.status, 503);
  assert.ok(Date.now() - started < 380, 'gave up at the S2 timeout');
  assert.equal(s.portfolio.calls.length, 0);
  await s.close();
});

test('unknown tickers are reported as such (S2-FR4 via S3)', async () => {
  const s = await setup({ s2: () => ({ status: 404, body: { error: { code: 'UNKNOWN_TICKER', message: 'No stock found with the ticker "ZZZZ".' } } }), s4: applied });
  const res = await s.trade({ ...order, ticker: 'ZZZZ' });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'UNKNOWN_TICKER');
  await s.close();
});

test('S4 rejections pass through unchanged (S3-QR2)', async () => {
  const s = await setup({ s2: priceOk, s4: () => ({ status: 409, body: { error: { code: 'INSUFFICIENT_FUNDS', message: 'Not enough virtual cash' } } }) });
  const res = await s.trade(order);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'INSUFFICIENT_FUNDS');
  await s.close();
});

test('S4 not registered: refused with "nothing changed"', async () => {
  const s = await setup({ s2: priceOk, s4: null });
  const res = await s.trade(order);
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'PORTFOLIO_SERVICE_UNAVAILABLE');
  assert.match(res.body.error.message, /nothing changed/);
  await s.close();
});

test('S4 too slow: outcome unknown, and the client is told a retry is safe (S3-QR5)', async () => {
  const s = await setup({ s2: priceOk, s4: (call) => ({ ...applied(call), delayMs: 400 }) });
  const res = await s.trade(order);
  assert.equal(res.status, 504);
  assert.equal(res.body.error.code, 'TRADE_OUTCOME_UNKNOWN');
  assert.equal(res.body.error.details.retrySafe, true);
  assert.equal(res.body.error.details.requestId, 'req-12345678');
  await s.close();
});
