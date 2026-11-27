/**
 * S3's clients for S2 (prices) and S4 (atomic trade). Both are found through the registry and
 * called with a timeout, so the whole trade fits the 3 s target (S3-QR6): S2 gets 1 s and S4 1.5 s,
 * leaving 0.5 s of slack (PR2 Section 8.2).
 */
import { ApiError, callService } from '@mocktrade/shared-lib';

function describe(err, label, timeoutMs) {
  if (err.code === 'SERVICE_UNAVAILABLE') return `the ${label} is not available`;
  if (err.code === 'TIMEOUT') return `the ${label} did not answer within ${timeoutMs / 1000} s`;
  if (err.code === 'NETWORK') return `could not connect to the ${label}`;
  return err.message;
}

export function createStockClient({ registry, timeoutMs = 1000 }) {
  return {
    async getQuote(ticker) {
      let res;
      try {
        res = await callService(registry, 'stock-service', `/stocks/${encodeURIComponent(ticker)}/quote`, { timeoutMs });
      } catch (err) {
        throw new ApiError(503, 'STOCK_SERVICE_UNAVAILABLE', `Could not get a price for ${ticker}: ${describe(err, 'Stock Information Service', timeoutMs)}. No trade was made.`);
      }
      if (res.status === 404 || res.status === 400) {
        throw new ApiError(res.status, res.data?.error?.code || 'UNKNOWN_TICKER', res.data?.error?.message || `No stock found with the ticker "${ticker}".`);
      }
      if (!res.ok || typeof res.data?.price !== 'number') {
        throw new ApiError(503, 'STOCK_DATA_UNAVAILABLE', `No price is available for ${ticker} right now. No trade was made.`);
      }
      return res.data;
    },
  };
}

// Rejections from S4 that are about the trade itself and mean "nothing changed".
const BUSINESS_REJECTIONS = new Set(['INSUFFICIENT_FUNDS', 'INSUFFICIENT_SHARES', 'NO_PORTFOLIO', 'REQUEST_ID_REUSED']);

export function createPortfolioClient({ registry, serviceKey, timeoutMs = 1500 }) {
  return {
    async applyTrade(userId, trade) {
      let res;
      try {
        res = await callService(registry, 'portfolio-service', `/internal/portfolios/${encodeURIComponent(userId)}/trades`, {
          method: 'POST',
          body: trade,
          headers: { 'X-Service-Key': serviceKey },
          timeoutMs,
        });
      } catch (err) {
        // The request may have reached S4 before the answer was lost. The request ID makes a retry safe.
        if (err.code === 'TIMEOUT' || (err.code === 'NETWORK' && !err.refused)) {
          throw new ApiError(504, 'TRADE_OUTCOME_UNKNOWN', `${describe(err, 'Portfolio Service', timeoutMs)}, so the trade could not be confirmed. It is safe to retry: the same request is never executed twice.`, {
            requestId: trade.requestId,
            retrySafe: true,
          });
        }
        throw new ApiError(503, 'PORTFOLIO_SERVICE_UNAVAILABLE', `${describe(err, 'Portfolio Service', timeoutMs)}, so no trade was made and nothing changed.`, { retrySafe: true });
      }
      if (res.ok) return res.data;
      const error = res.data?.error ?? {};
      if (BUSINESS_REJECTIONS.has(error.code) || res.status === 400) throw new ApiError(res.status, error.code || 'TRADE_REJECTED', error.message || 'The trade was rejected.', error.details);
      if (res.status >= 500) {
        // S4 rolls its transaction back on any failure, so a 5xx from S4 means nothing changed.
        throw new ApiError(503, 'PORTFOLIO_SERVICE_UNAVAILABLE', `${error.message || 'The Portfolio Service failed'}. No trade was made and nothing changed.`, { retrySafe: true });
      }
      throw new ApiError(502, 'PORTFOLIO_SERVICE_ERROR', `The Portfolio Service refused the request (${error.code || res.status}). No trade was made.`);
    },
  };
}
