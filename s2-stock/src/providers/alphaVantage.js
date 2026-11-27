/**
 * Quote provider adapter (PR2 Section 4.5): the only module that knows about Alpha Vantage.
 * Switching data provider means writing another adapter with the same three methods
 * (getQuote, search, getOverview); nothing outside s2-stock changes.
 *
 * Alpha Vantage reports quota and input problems with HTTP 200, so every response is checked for
 * a usable payload, not just the status code (PR2 Section 8.5).
 */
const BASE_URL = 'https://www.alphavantage.co/query';

export class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Alpha Vantage refused the call because of its rate limit. scope is "minute" or "day". */
export class ProviderLimitError extends ProviderError {
  constructor(message, scope) {
    super(message);
    this.name = 'ProviderLimitError';
    this.scope = scope;
  }
}

const number = (value) => {
  if (value === undefined || value === null || value === '' || value === 'None' || value === '-') return null;
  const n = Number(String(value).replace('%', ''));
  return Number.isFinite(n) ? n : null;
};

const titleCase = (text) =>
  typeof text === 'string' && text ? text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null;

export function createAlphaVantageProvider({ apiKey, baseUrl = BASE_URL, timeoutMs = 5000, fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error('An Alpha Vantage API key is required');

  async function call(params) {
    const url = new URL(baseUrl);
    for (const [name, value] of Object.entries({ ...params, apikey: apiKey })) url.searchParams.set(name, value);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let data;
    try {
      const res = await fetchImpl(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) throw new ProviderError(`Alpha Vantage answered HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(controller.signal.aborted ? `Alpha Vantage did not answer within ${timeoutMs} ms` : `Could not reach Alpha Vantage: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }

    const notice = data?.Note || data?.Information;
    if (notice) {
      if (/rate limit|requests? per|call frequency|spreading out|premium/i.test(notice)) {
        const daily = /per day|daily/i.test(notice) && !/per (minute|second)/i.test(notice);
        throw new ProviderLimitError(notice, daily ? 'day' : 'minute');
      }
      throw new ProviderError(notice);
    }
    if (data?.['Error Message']) throw new ProviderError(data['Error Message']);
    return data;
  }

  return {
    name: 'alpha-vantage',

    /** Latest price, or null when Alpha Vantage does not know the symbol. */
    async getQuote(symbol) {
      const data = await call({ function: 'GLOBAL_QUOTE', symbol });
      const quote = data?.['Global Quote'];
      if (!quote || Object.keys(quote).length === 0) return null;
      const returned = String(quote['01. symbol'] || '').toUpperCase();
      // S2-QR3 data integrity: never hand out a price for a different ticker than the one asked for.
      if (returned !== symbol.toUpperCase()) throw new ProviderError(`Asked for ${symbol} but received ${returned || 'no symbol'}`);
      const price = number(quote['05. price']);
      if (!price || price <= 0) throw new ProviderError(`The quote for ${symbol} has no valid price`);
      return {
        symbol: returned,
        price,
        open: number(quote['02. open']),
        high: number(quote['03. high']),
        low: number(quote['04. low']),
        volume: number(quote['06. volume']),
        latestTradingDay: quote['07. latest trading day'] || null,
        previousClose: number(quote['08. previous close']),
        change: number(quote['09. change']),
        changePercent: number(quote['10. change percent']),
      };
    },

    /** Ticker search by symbol or company name. */
    async search(keywords) {
      const data = await call({ function: 'SYMBOL_SEARCH', keywords });
      if (!Array.isArray(data?.bestMatches)) throw new ProviderError('Unexpected search response from Alpha Vantage');
      return data.bestMatches.map((match) => ({
        symbol: String(match['1. symbol'] || '').toUpperCase(),
        name: match['2. name'] || '',
        type: match['3. type'] || null,
        region: match['4. region'] || null,
        currency: match['8. currency'] || null,
        matchScore: number(match['9. matchScore']),
      }));
    },

    /** Company information, or null when there is none (unknown symbol, or an ETF). */
    async getOverview(symbol) {
      const data = await call({ function: 'OVERVIEW', symbol });
      if (!data?.Symbol) return null;
      if (String(data.Symbol).toUpperCase() !== symbol.toUpperCase()) throw new ProviderError(`Asked for ${symbol} but received ${data.Symbol}`);
      return {
        name: data.Name || symbol,
        description: data.Description || null,
        exchange: data.Exchange || null,
        currency: data.Currency || null,
        country: data.Country || null,
        sector: titleCase(data.Sector),
        industry: titleCase(data.Industry),
        marketCap: number(data.MarketCapitalization),
        peRatio: number(data.PERatio),
        dividendYield: number(data.DividendYield),
        week52High: number(data['52WeekHigh']),
        week52Low: number(data['52WeekLow']),
      };
    },
  };
}
