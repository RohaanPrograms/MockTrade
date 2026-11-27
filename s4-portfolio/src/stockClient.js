import { ApiError, callService } from '@mocktrade/shared-lib';

/**
 * S4's client for S2 prices. S2 is found through the registry, never through a hard-coded address.
 * If S2 is down or cannot price every holding, valuation fails with 503 STOCK_DATA_UNAVAILABLE,
 * while holdings themselves (GET /portfolios/me) keep working without S2 (PR2 Section 7.2).
 */
export function createStockClient({ registry, timeoutMs = 2000 }) {
  const unavailable = (detail) =>
    new ApiError(503, 'STOCK_DATA_UNAVAILABLE', `Stock data is unavailable right now (${detail}), so your portfolio cannot be valued. Your holdings are still listed.`);

  return {
    async getQuotes(tickers) {
      let res;
      try {
        res = await callService(registry, 'stock-service', `/stocks/quotes?tickers=${tickers.map(encodeURIComponent).join(',')}`, { timeoutMs });
      } catch (err) {
        const reason = {
          SERVICE_UNAVAILABLE: 'the Stock Information Service is not running',
          TIMEOUT: `the Stock Information Service did not answer within ${timeoutMs / 1000} s`,
          NETWORK: 'could not connect to the Stock Information Service',
        }[err.code];
        throw unavailable(reason ?? err.message);
      }
      if (!res.ok) throw unavailable(res.data?.error?.message || `HTTP ${res.status}`);
      const quotes = res.data?.quotes ?? {};
      const missing = tickers.filter((ticker) => !quotes[ticker]);
      if (missing.length > 0) throw unavailable(`no current price for ${missing.join(', ')}`);
      return quotes;
    },
  };
}
