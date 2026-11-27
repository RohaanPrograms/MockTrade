/**
 * S2 core logic: prices with a cache, seeded fallback data and stale marking (ASR8, PR2 Figure 9).
 *
 *   price request -> fresh in cache?            yes -> return it (no Alpha Vantage request used)
 *                 -> no: ask Alpha Vantage      quote received in time -> cache it, return it
 *                                               no quote, error or slow -> last known or seeded price, marked stale
 *
 * With a fallback price in hand S2 waits at most 0.8 s for Alpha Vantage, inside the 1 s that
 * S3 allows it during a trade (2.5 s when a person is viewing a stock, within the 3 s target).
 * A late answer still refills the cache for the next request.
 */
import { ApiError } from '@mocktrade/shared-lib';
import { ProviderLimitError } from './providers/alphaVantage.js';

export class UnknownTickerError extends ApiError {
  constructor(symbol) {
    super(404, 'UNKNOWN_TICKER', `No stock found with the ticker "${symbol}".`);
  }
}

export class StockDataUnavailableError extends ApiError {
  constructor(message) {
    super(503, 'STOCK_DATA_UNAVAILABLE', message);
  }
}

const TIMED_OUT = Symbol('timed out');

function withDeadline(promise, ms) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export function createStockService({
  provider = null,
  quota,
  seed,
  priceTtlMs = 3_600_000,
  infoTtlMs = 86_400_000,
  searchTtlMs = 86_400_000,
  quoteDeadlineMs = 800, // trade path: fits inside the 1 s S3 allows S2 (PR2 Section 8.2)
  detailDeadlineMs = 2500, // people viewing a stock: fits the 3 s search target (S2-QR1)
  slowDeadlineMs = 4000,
  logger,
  now = () => Date.now(),
}) {
  const seeded = new Map(seed.stocks.map((stock) => [stock.symbol.toUpperCase(), stock]));
  const prices = new Map(); // symbol -> { quote, fetchedAt }; expired entries become "last known" prices
  const infos = new Map(); // symbol -> { info, fetchedAt }
  const searches = new Map(); // lower-case query -> { results, fetchedAt }
  const missing = new Map(); // symbol -> when Alpha Vantage said it does not exist
  const inflight = new Map(); // identical concurrent requests share one Alpha Vantage call
  let providerCalls = 0;

  const iso = (time) => new Date(time).toISOString();

  /** One Alpha Vantage call: de-duplicated and counted against the quota. Never throws. */
  function ask(key, work) {
    if (inflight.has(key)) return inflight.get(key);
    const promise = (async () => {
      if (!provider) return { status: 'error', reason: 'no Alpha Vantage API key is configured' };
      const denied = quota.tryAcquire();
      if (denied) return { status: 'error', reason: denied };
      providerCalls += 1;
      try {
        const value = await work();
        return value === null || value === undefined ? { status: 'not-found' } : { status: 'ok', value };
      } catch (err) {
        if (err instanceof ProviderLimitError) {
          quota.block(err.scope);
          logger.warn(`Alpha Vantage ${err.scope} limit reached: serving cached and seeded prices until it resets`);
        } else {
          logger.warn(`Alpha Vantage call failed: ${err.message}`);
        }
        return { status: 'error', reason: err.message };
      }
    })().finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  }

  // ----- prices ---------------------------------------------------------------------------------

  function seedQuote(symbol) {
    const stock = seeded.get(symbol);
    if (!stock || !(stock.price > 0)) return null;
    return {
      symbol,
      price: stock.price,
      open: null,
      high: null,
      low: null,
      volume: null,
      latestTradingDay: stock.priceDate ?? null,
      previousClose: stock.previousClose ?? null,
      change: stock.change ?? null,
      changePercent: stock.changePercent ?? null,
      source: 'seed',
      seedPriceSource: stock.priceSource ?? 'approximate',
      stale: true,
      asOf: stock.priceDate ?? null,
    };
  }

  function fallbackQuote(symbol) {
    const cached = prices.get(symbol);
    if (cached) return { ...cached.quote, source: 'last-known', stale: true, asOf: iso(cached.fetchedAt) };
    return seedQuote(symbol);
  }

  function refreshQuote(symbol) {
    return ask(`quote:${symbol}`, () => provider.getQuote(symbol)).then((outcome) => {
      if (outcome.status === 'ok') {
        prices.set(symbol, { quote: outcome.value, fetchedAt: now() });
        missing.delete(symbol);
      } else if (outcome.status === 'not-found') {
        missing.set(symbol, now());
      }
      return outcome;
    });
  }

  async function getQuote(symbol, { deadlineMs = quoteDeadlineMs } = {}) {
    const cached = prices.get(symbol);
    if (cached && now() - cached.fetchedAt < priceTtlMs) {
      return { ...cached.quote, source: 'alpha-vantage', stale: false, asOf: iso(cached.fetchedAt) };
    }
    const missingAt = missing.get(symbol);
    if (missingAt !== undefined && now() - missingAt < priceTtlMs && !seeded.has(symbol)) throw new UnknownTickerError(symbol);

    const fallback = fallbackQuote(symbol);
    const outcome = await withDeadline(refreshQuote(symbol), fallback ? deadlineMs : slowDeadlineMs);
    if (outcome === TIMED_OUT) {
      if (fallback) return fallback;
      throw new StockDataUnavailableError(`No price for ${symbol} yet: the data provider is slow. Please try again in a moment.`);
    }
    if (outcome.status === 'ok') {
      return { ...outcome.value, source: 'alpha-vantage', stale: false, asOf: iso(prices.get(symbol)?.fetchedAt ?? now()) };
    }
    if (fallback) return fallback;
    if (outcome.status === 'not-found') throw new UnknownTickerError(symbol);
    throw new StockDataUnavailableError(`No price is available for ${symbol} right now (${outcome.reason}).`);
  }

  async function getQuotes(symbols) {
    const settled = await Promise.allSettled(symbols.map((symbol) => getQuote(symbol)));
    const quotes = {};
    const errors = {};
    settled.forEach((result, i) => {
      if (result.status === 'fulfilled') quotes[symbols[i]] = result.value;
      else errors[symbols[i]] = { code: result.reason.code || 'ERROR', message: result.reason.message };
    });
    return { quotes, errors };
  }

  // ----- company information --------------------------------------------------------------------

  const infoFromSeed = (stock) => ({
    name: stock.name,
    description: stock.description ?? null,
    exchange: stock.exchange ?? null,
    currency: stock.currency ?? 'USD',
    country: stock.country ?? null,
    sector: stock.sector ?? null,
    industry: stock.industry ?? null,
    infoSource: 'seed',
  });

  function infoFromSearch(symbol) {
    for (const { results } of searches.values()) {
      const match = results.find((r) => r.symbol === symbol);
      if (match) {
        return { name: match.name, description: null, exchange: null, currency: match.currency, country: match.region, sector: null, industry: null, infoSource: 'search' };
      }
    }
    return null;
  }

  async function getInfo(symbol) {
    const stock = seeded.get(symbol);
    if (stock) return infoFromSeed(stock);
    const cached = infos.get(symbol);
    if (cached && now() - cached.fetchedAt < infoTtlMs) return cached.info;
    const fetching = ask(`overview:${symbol}`, () => provider.getOverview(symbol)).then((outcome) => {
      if (outcome.status === 'ok') infos.set(symbol, { info: { ...outcome.value, infoSource: 'alpha-vantage' }, fetchedAt: now() });
      return outcome;
    });
    const outcome = await withDeadline(fetching, slowDeadlineMs);
    if (outcome !== TIMED_OUT && outcome.status === 'ok') return infos.get(symbol).info;
    return cached?.info ?? infoFromSearch(symbol);
  }

  /** Everything the stock page shows: company information plus the current quote (S2-FR3). */
  async function getStock(symbol) {
    let quote = null;
    let quoteError = null;
    try {
      quote = await getQuote(symbol, { deadlineMs: detailDeadlineMs });
    } catch (err) {
      if (err instanceof UnknownTickerError) throw err; // no point spending a request on its company profile
      quoteError = err;
    }
    const info = await getInfo(symbol);
    if (!quote && !info) throw quoteError;
    return {
      symbol,
      ...(info ?? { name: symbol, description: null, exchange: null, currency: null, country: null, sector: null, industry: null, infoSource: 'none' }),
      quote,
      quoteError: quoteError ? { code: quoteError.code, message: quoteError.message } : null,
    };
  }

  // ----- search ---------------------------------------------------------------------------------

  const toResult = (stock, source) => ({
    symbol: stock.symbol,
    name: stock.name,
    exchange: stock.exchange ?? null,
    region: stock.country ?? stock.region ?? null,
    currency: stock.currency ?? null,
    source,
  });

  /** S2-FR1: search by ticker (or company name). Seeded tickers never cost an Alpha Vantage request. */
  async function search(query) {
    const q = query.trim();
    const all = [...seeded.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (!q) return { query: q, source: 'seed', results: all.map((stock) => toResult(stock, 'seed')) };

    const upper = q.toUpperCase();
    const lower = q.toLowerCase();
    const local = all
      .filter((stock) => stock.symbol.startsWith(upper) || stock.name.toLowerCase().includes(lower))
      .sort((a, b) => Number(b.symbol === upper) - Number(a.symbol === upper))
      .slice(0, 10);
    if (local.length > 0) return { query: q, source: 'seed', results: local.map((stock) => toResult(stock, 'seed')) };

    const cached = searches.get(lower);
    if (cached && now() - cached.fetchedAt < searchTtlMs) return { query: q, source: 'alpha-vantage', results: cached.results };

    const fetching = ask(`search:${lower}`, () => provider.search(q)).then((outcome) => {
      if (outcome.status === 'ok') {
        const results = outcome.value.slice(0, 10).map((r) => ({ ...r, exchange: null, source: 'alpha-vantage' }));
        searches.set(lower, { results, fetchedAt: now() });
      }
      return outcome;
    });
    const outcome = await withDeadline(fetching, slowDeadlineMs);
    if (outcome !== TIMED_OUT && outcome.status === 'ok') {
      const { results } = searches.get(lower);
      return { query: q, source: 'alpha-vantage', results, ...(results.length ? {} : { note: `No stocks match "${q}".` }) };
    }
    return {
      query: q,
      source: 'none',
      results: [],
      note: 'Live search is unavailable right now (data provider limit or outage). Popular tickers such as AAPL, MSFT and IBM still work.',
    };
  }

  function status() {
    return {
      provider: provider ? provider.name : 'none (seeded prices only)',
      providerCallsSinceStart: providerCalls,
      quota: quota.status(),
      cachedPrices: prices.size,
      seededTickers: seeded.size,
      priceCacheTtlSeconds: Math.round(priceTtlMs / 1000),
    };
  }

  return { getQuote, getQuotes, getStock, search, status };
}
