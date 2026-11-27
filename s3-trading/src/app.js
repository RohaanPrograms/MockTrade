import express from 'express';
import { randomUUID } from 'node:crypto';
import { ApiError, applyCommonMiddleware, finishApp, normaliseTicker, parsePositiveInt, REQUEST_ID_PATTERN, requireUser } from '@mocktrade/shared-lib';

/**
 * S3 Trading Service (PR2 Section 5.2):
 *   POST /trades   buy or sell: side, ticker, quantity, request ID (S3-FR1, FR2)
 *
 * Flow (PR2 Figure 8): verify the token (S3-QR3) -> get the price from S2 (S3-FR4) -> ask S4 to apply
 * the trade at that price in one atomic operation, which checks cash or shares and updates the
 * portfolio (S3-FR3, FR5, FR6). S3 owns no data; it coordinates. A trade either completes or changes
 * nothing (S3-QR1), and repeating a request ID never trades twice (S3-QR5).
 */
function parseOrder(body = {}) {
  if (body.side !== 'buy' && body.side !== 'sell') throw new ApiError(400, 'INVALID_SIDE', 'Choose buy or sell.');
  const ticker = normaliseTicker(body.ticker);
  if (!ticker) throw new ApiError(400, 'INVALID_TICKER', 'Enter a valid ticker symbol, such as AAPL.');
  const quantity = parsePositiveInt(body.quantity, { max: 1_000_000 });
  if (!quantity) throw new ApiError(400, 'INVALID_QUANTITY', 'Enter a whole number of shares from 1 to 1,000,000.');
  const requestId = body.requestId ?? randomUUID();
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
    throw new ApiError(400, 'INVALID_REQUEST_ID', 'requestId must be 8-64 letters, digits, dashes or underscores.');
  }
  return { side: body.side, ticker, quantity, requestId };
}

export function createTradingApp({ stockClient, portfolioClient, verifyToken, logger, allowedOrigins = '*' }) {
  const app = express();
  applyCommonMiddleware(app, express, { logger, allowedOrigins });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'trading-service', dependsOn: ['stock-service', 'portfolio-service'] });
  });

  app.post('/trades', requireUser(verifyToken), async (req, res) => {
    const order = parseOrder(req.body);
    const quote = await stockClient.getQuote(order.ticker);
    const result = await portfolioClient.applyTrade(req.user.id, { ...order, price: quote.price, priceStale: Boolean(quote.stale) });
    logger.info(`${req.user.username}: ${order.side} ${order.quantity} ${order.ticker} @ ${quote.price}${quote.stale ? ' (stale price)' : ''} -> ${result.replayed ? 'already done (retry)' : 'done'}`);
    res.status(result.replayed ? 200 : 201).json({
      ...result,
      quote: { price: quote.price, stale: Boolean(quote.stale), source: quote.source ?? null, asOf: quote.asOf ?? null },
    });
  });

  finishApp(app, logger);
  return app;
}
