import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createTokenSigner, createTokenVerifier, generateRsaKeyPair, silentLogger } from '@mocktrade/shared-lib';
import { analysePortfolio } from '../src/analytics.js';
import { createAnalyticsApp } from '../src/app.js';

// $10,000 start. Bought 10 AAPL at 100 and 5 MSFT at 400; later sold 5 more AAPL bought at 100 for 120 (+100 realized).
const VALUE = {
  cash: 7100,
  startingBalance: 10_000,
  holdingsValue: 3250,
  totalValue: 10_350,
  realizedPL: 100,
  tradeCount: 4,
  anyPriceStale: false,
  holdings: [
    { ticker: 'AAPL', quantity: 10, averageCost: 100, totalCost: 1000, price: 125, marketValue: 1250, priceStale: false },
    { ticker: 'MSFT', quantity: 5, averageCost: 400, totalCost: 2000, price: 400, marketValue: 2000, priceStale: false },
  ],
};

test('total P/L and percentage return come from the starting balance (S5-FR1, FR2)', () => {
  const a = analysePortfolio(VALUE);
  assert.equal(a.totalPL, 350);
  assert.equal(a.totalReturnPercent, 3.5);
});

test('realized + unrealized P/L always equals total P/L', () => {
  const a = analysePortfolio(VALUE);
  assert.equal(a.unrealizedPL, 250);
  assert.equal(a.realizedPL + a.unrealizedPL, a.totalPL);
});

test('per-holding return, allocation and best/worst performers', () => {
  const a = analysePortfolio(VALUE);
  assert.deepEqual(a.holdings.map((h) => h.ticker), ['MSFT', 'AAPL'], 'largest position first');
  const aapl = a.holdings.find((h) => h.ticker === 'AAPL');
  assert.equal(aapl.returnPercent, 25);
  assert.equal(aapl.weightPercent, 12.08);
  assert.equal(a.bestPerformer.ticker, 'AAPL');
  assert.equal(a.worstPerformer.ticker, 'MSFT');
  assert.equal(a.cashWeightPercent, 68.6);
});

test('an all-cash portfolio has zero P/L and no performers', () => {
  const a = analysePortfolio({ ...VALUE, cash: 10_000, holdingsValue: 0, totalValue: 10_000, realizedPL: 0, holdings: [] });
  assert.equal(a.totalPL, 0);
  assert.equal(a.bestPerformer, null);
  assert.equal(a.cashWeightPercent, 100);
});

test('HTTP: needs a token, forwards it to S4, and reports S4 or S2 failures clearly', async () => {
  const keys = generateRsaKeyPair();
  const token = createTokenSigner(keys.privateKey)({ sub: 'user-1', username: 'alice' }).token;
  let failure = null;
  let forwardedToken = null;
  const portfolioClient = {
    async getValue(t) {
      forwardedToken = t;
      if (failure) throw failure;
      return VALUE;
    },
  };
  const app = createAnalyticsApp({ portfolioClient, verifyToken: createTokenVerifier(keys.publicKey), logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const get = async (auth) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/analytics/me`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
    return { status: res.status, body: await res.json() };
  };

  assert.equal((await get(null)).status, 401);
  const ok = await get(token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.totalReturnPercent, 3.5);
  assert.equal(forwardedToken, token);

  failure = new ApiError(503, 'PORTFOLIO_SERVICE_UNAVAILABLE', 'Analytics needs the Portfolio Service');
  assert.equal((await get(token)).body.error.code, 'PORTFOLIO_SERVICE_UNAVAILABLE');
  failure = new ApiError(503, 'STOCK_DATA_UNAVAILABLE', 'Stock data is unavailable');
  assert.equal((await get(token)).body.error.code, 'STOCK_DATA_UNAVAILABLE');
  server.close();
});
