import { ApiError, callService } from '@mocktrade/shared-lib';

/**
 * S5 gets priced holdings from S4 only (S5-FR4, S5-QR2). It forwards the user's own token, so S4
 * still decides whose portfolio is returned: S5 cannot ask for anyone else's (S4-QR2).
 */
export function createPortfolioClient({ registry, timeoutMs = 2500 }) {
  return {
    async getValue(token) {
      let res;
      try {
        res = await callService(registry, 'portfolio-service', '/portfolios/me/value', { headers: { Authorization: `Bearer ${token}` }, timeoutMs });
      } catch (err) {
        const reason = err.code === 'TIMEOUT' ? `no answer within ${timeoutMs / 1000} s` : err.code === 'SERVICE_UNAVAILABLE' ? 'not registered' : 'could not connect';
        throw new ApiError(503, 'PORTFOLIO_SERVICE_UNAVAILABLE', `Analytics needs the Portfolio Service, which is unavailable right now (${reason}).`);
      }
      if (res.ok) return res.data;
      const error = res.data?.error ?? {};
      if (res.status === 404) throw new ApiError(404, 'NO_PORTFOLIO', 'Set a starting balance on the Portfolio page first.');
      if (res.status === 401) throw new ApiError(401, error.code || 'INVALID_TOKEN', error.message || 'Please log in again.');
      if (error.code === 'STOCK_DATA_UNAVAILABLE') throw new ApiError(503, 'STOCK_DATA_UNAVAILABLE', error.message);
      throw new ApiError(503, 'PORTFOLIO_SERVICE_UNAVAILABLE', error.message || `The Portfolio Service failed (HTTP ${res.status}).`);
    },
  };
}
