import { test } from 'node:test';
import assert from 'node:assert/strict';
import { silentLogger } from '@mocktrade/shared-lib';
import { createStockService, UnknownTickerError, StockDataUnavailableError } from '../src/stockService.js';
import { createQuota } from '../src/quota.js';
import { createAlphaVantageProvider, ProviderError, ProviderLimitError } from '../src/providers/alphaVantage.js';
import { createStockApp } from '../src/app.js';

const SEED = {
  stocks: [
    { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', price: 230, priceSource: 'approximate' },
    { symbol: 'IBM', name: 'International Business Machines Corporation', exchange: 'NYSE', price: 280 },
  ],
};

function fakeProvider(behaviour = {}) {
  const calls = [];
  const provider = {
    name: 'fake',
    calls,
    async getQuote(symbol) {
      calls.push(`quote:${symbol}`);
      if (behaviour.getQuote) return behaviour.getQuote(symbol);
      return { symbol, price: 101.5, previousClose: 100, change: 1.5, changePercent: 1.5, latestTradingDay: '2026-11-27' };
    },
    async search(query) {
      calls.push(`search:${query}`);
      return [{ symbol: 'PLTR', name: 'Palantir Technologies Inc.', region: 'United States', currency: 'USD' }];
    },
    async getOverview(symbol) {
      calls.push(`overview:${symbol}`);
      return { name: 'Palantir Technologies Inc.', exchange: 'NASDAQ', currency: 'USD', sector: 'Technology' };
    },
  };
  return provider;
}

function service({ provider = fakeProvider(), clock = { t: Date.UTC(2026, 10, 27, 15) }, ...options } = {}) {
  const now = () => clock.t;
  const stocks = createStockService({ provider, quota: createQuota({ now }), seed: SEED, logger: silentLogger, now, ...options });
  return { stocks, provider, clock };
}

test('with no API key, seeded prices are served and marked stale (S2-FR5)', async () => {
  const { stocks } = service({ provider: null });
  const quote = await stocks.getQuote('AAPL');
  assert.equal(quote.price, 230);
  assert.equal(quote.stale, true);
  assert.equal(quote.source, 'seed');
});

test('only a cache miss spends an Alpha Vantage request (ASR8)', async () => {
  const { stocks, provider, clock } = service();
  assert.equal((await stocks.getQuote('AAPL')).source, 'alpha-vantage');
  clock.t += 30 * 60_000;
  const cached = await stocks.getQuote('AAPL');
  assert.equal(cached.stale, false);
  assert.equal(cached.price, 101.5);
  assert.deepEqual(provider.calls, ['quote:AAPL']);
});

test('after the cache expires, a failed refresh serves the last known price, marked stale', async () => {
  let fail = false;
  const provider = fakeProvider({ getQuote: (symbol) => {
    if (fail) throw new ProviderError('network down');
    return { symbol, price: 150 };
  } });
  const { stocks, clock } = service({ provider });
  await stocks.getQuote('AAPL');
  fail = true;
  clock.t += 61 * 60_000;
  const quote = await stocks.getQuote('AAPL');
  assert.equal(quote.price, 150);
  assert.equal(quote.source, 'last-known');
  assert.equal(quote.stale, true);
});

test('when Alpha Vantage reports its daily limit, S2 stops asking until the limit resets', async () => {
  const provider = fakeProvider({ getQuote: () => { throw new ProviderLimitError('standard API rate limit is 25 requests per day', 'day'); } });
  const { stocks } = service({ provider });
  assert.equal((await stocks.getQuote('AAPL')).source, 'seed');
  assert.equal((await stocks.getQuote('IBM')).source, 'seed');
  assert.equal(provider.calls.length, 1, 'no requests are spent once the limit is known');
  assert.match(stocks.status().quota.blockReason, /daily limit/);
});

test('a slow provider: the stale price comes back within the deadline and the late answer refills the cache', async () => {
  const provider = fakeProvider({ getQuote: (symbol) => new Promise((resolve) => setTimeout(() => resolve({ symbol, price: 199 }), 120)) });
  const { stocks } = service({ provider, quoteDeadlineMs: 30 });
  const started = Date.now();
  const first = await stocks.getQuote('AAPL');
  assert.ok(Date.now() - started < 100, 'answered before the provider did');
  assert.equal(first.source, 'seed');
  await new Promise((resolve) => setTimeout(resolve, 150));
  const second = await stocks.getQuote('AAPL');
  assert.equal(second.price, 199);
  assert.equal(second.stale, false);
});

test('the stock page waits longer for a live price than the trade path does', async () => {
  const provider = fakeProvider({ getQuote: (symbol) => new Promise((resolve) => setTimeout(() => resolve({ symbol, price: 205 }), 60)) });
  const { stocks } = service({ provider, quoteDeadlineMs: 20, detailDeadlineMs: 500 });
  const page = await stocks.getStock('AAPL');
  assert.equal(page.quote.price, 205, 'a person viewing the stock gets the live price');
  assert.equal(page.quote.stale, false);
});

test('unknown tickers get 404 and are remembered, so a typo costs one request at most (S2-FR4)', async () => {
  const provider = fakeProvider({ getQuote: () => null });
  const { stocks } = service({ provider });
  await assert.rejects(stocks.getStock('ZZZZZ'), UnknownTickerError);
  await assert.rejects(stocks.getQuote('ZZZZZ'), UnknownTickerError);
  assert.deepEqual(provider.calls, ['quote:ZZZZZ']);
});

test('an unseeded ticker with the provider down is reported as unavailable, not unknown (S2-QR2)', async () => {
  const provider = fakeProvider({ getQuote: () => { throw new ProviderError('timeout'); } });
  const { stocks } = service({ provider });
  await assert.rejects(stocks.getQuote('PLTR'), StockDataUnavailableError);
});

test('S2 never sends more than 5 requests per minute', async () => {
  const { stocks, provider, clock } = service({ priceTtlMs: 1 });
  for (let i = 0; i < 8; i++) {
    clock.t += 2;
    await stocks.getQuote(i % 2 ? 'AAPL' : 'IBM');
  }
  assert.equal(provider.calls.length, 5);
  clock.t += 61_000;
  await stocks.getQuote('AAPL');
  assert.equal(provider.calls.length, 6, 'allowed again a minute later');
});

test('search: seeded tickers cost nothing; other queries use one request and are cached (S2-FR1)', async () => {
  const { stocks, provider } = service();
  const seeded = await stocks.search('app');
  assert.deepEqual(seeded.results.map((r) => r.symbol), ['AAPL']);
  const live = await stocks.search('PLTR');
  assert.equal(live.results[0].name, 'Palantir Technologies Inc.');
  await stocks.search('pltr');
  assert.deepEqual(provider.calls, ['search:PLTR']);
});

test('stock details combine company information and the quote (S2-FR3)', async () => {
  const { stocks } = service();
  const apple = await stocks.getStock('AAPL');
  assert.equal(apple.name, 'Apple Inc.');
  assert.equal(apple.infoSource, 'seed');
  assert.equal(apple.quote.price, 101.5);
  const palantir = await stocks.getStock('PLTR');
  assert.equal(palantir.exchange, 'NASDAQ');
  assert.equal(palantir.infoSource, 'alpha-vantage');
});

// ----- Alpha Vantage adapter: response parsing -----------------------------------------------------

const respond = (body) => async () => ({ ok: true, status: 200, json: async () => body });

test('adapter parses a GLOBAL_QUOTE response', async () => {
  const provider = createAlphaVantageProvider({
    apiKey: 'k',
    fetchImpl: respond({ 'Global Quote': { '01. symbol': 'IBM', '05. price': '281.2500', '07. latest trading day': '2026-11-26', '08. previous close': '279.0000', '09. change': '2.2500', '10. change percent': '0.8065%' } }),
  });
  const quote = await provider.getQuote('IBM');
  assert.equal(quote.price, 281.25);
  assert.equal(quote.changePercent, 0.8065);
  assert.equal(quote.latestTradingDay, '2026-11-26');
});

test('adapter: empty quote means unknown symbol; quota and error messages are errors (checked by content)', async () => {
  const unknown = createAlphaVantageProvider({ apiKey: 'k', fetchImpl: respond({ 'Global Quote': {} }) });
  assert.equal(await unknown.getQuote('ZZZZZ'), null);

  const daily = createAlphaVantageProvider({ apiKey: 'k', fetchImpl: respond({ Information: 'Our standard API rate limit is 25 requests per day.' }) });
  await assert.rejects(daily.getQuote('IBM'), (err) => err instanceof ProviderLimitError && err.scope === 'day');

  const burst = createAlphaVantageProvider({ apiKey: 'k', fetchImpl: respond({ Information: 'Please consider spreading out your free API requests more sparingly (1 request per second).' }) });
  await assert.rejects(burst.getQuote('IBM'), (err) => err instanceof ProviderLimitError && err.scope === 'minute');

  const invalid = createAlphaVantageProvider({ apiKey: 'k', fetchImpl: respond({ 'Error Message': 'Invalid API call.' }) });
  await assert.rejects(invalid.getQuote('IBM'), ProviderError);

  const mismatch = createAlphaVantageProvider({ apiKey: 'k', fetchImpl: respond({ 'Global Quote': { '01. symbol': 'MSFT', '05. price': '1' } }) });
  await assert.rejects(mismatch.getQuote('IBM'), /Asked for IBM/, 'S2-QR3: a quote for another ticker is never accepted');
});

// ----- HTTP interface --------------------------------------------------------------------------------

test('HTTP routes: details, quote, batch quotes and input validation', async () => {
  const { stocks } = service();
  const app = createStockApp({ stocks, logger: silentLogger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const res = await fetch(base + path);
    return { status: res.status, body: await res.json() };
  };

  assert.equal((await get('/stocks/aapl')).body.symbol, 'AAPL');
  assert.equal((await get('/stocks/IBM/quote')).body.price, 101.5);
  const batch = await get('/stocks/quotes?tickers=AAPL,IBM');
  assert.deepEqual(Object.keys(batch.body.quotes).sort(), ['AAPL', 'IBM']);
  assert.equal((await get('/stocks/$$$')).status, 400);
  assert.equal((await get('/stocks/search?ticker=ib')).body.results[0].symbol, 'IBM');
  assert.equal((await get('/health')).body.service, 'stock-service');
  server.close();
});
