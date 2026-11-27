import express from 'express';
import { ApiError, applyCommonMiddleware, finishApp, normaliseTicker } from '@mocktrade/shared-lib';

/**
 * S2 Stock Information Service (PR2 Section 5.2):
 *   GET /stocks/search?ticker=   search by ticker or company name (S2-FR1)
 *   GET /stocks/:ticker          company information plus current price (S2-FR2, FR3, FR4)
 *   GET /stocks/:ticker/quote    price only; used by S3 Trading and S4 Portfolio
 *   GET /stocks/quotes?tickers=  several prices in one call; used by S4 for portfolio value
 *
 * Stock data is public, so these routes need no token. Only S2 talks to Alpha Vantage and the
 * API key never leaves the server (PR2 Section 9.2).
 */
const MAX_BATCH = 25;

function tickerOrThrow(raw) {
  const ticker = normaliseTicker(raw);
  if (!ticker) throw new ApiError(400, 'INVALID_TICKER', `"${String(raw).slice(0, 20)}" is not a valid ticker symbol.`);
  return ticker;
}

export function createStockApp({ stocks, logger, allowedOrigins = '*' }) {
  const app = express();
  applyCommonMiddleware(app, express, { logger, allowedOrigins });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'stock-service', ...stocks.status() });
  });

  app.get('/stocks/search', async (req, res) => {
    const query = String(req.query.ticker ?? req.query.q ?? '').slice(0, 40);
    res.json(await stocks.search(query));
  });

  app.get('/stocks/quotes', async (req, res) => {
    const requested = String(req.query.tickers ?? '').split(',').map((t) => t.trim()).filter(Boolean);
    if (requested.length === 0) throw new ApiError(400, 'NO_TICKERS', 'Give one or more tickers, e.g. ?tickers=AAPL,MSFT');
    if (requested.length > MAX_BATCH) throw new ApiError(400, 'TOO_MANY_TICKERS', `At most ${MAX_BATCH} tickers per request.`);
    const tickers = [...new Set(requested.map(tickerOrThrow))];
    res.json(await stocks.getQuotes(tickers));
  });

  // ?maxWaitMs= lets an interactive caller wait longer for a live price (100-3000 ms); S3 uses the 0.8 s default.
  app.get('/stocks/:ticker/quote', async (req, res) => {
    const wait = Number(req.query.maxWaitMs);
    const options = Number.isFinite(wait) && wait > 0 ? { deadlineMs: Math.min(3000, Math.max(100, wait)) } : {};
    res.json(await stocks.getQuote(tickerOrThrow(req.params.ticker), options));
  });

  app.get('/stocks/:ticker', async (req, res) => {
    res.json(await stocks.getStock(tickerOrThrow(req.params.ticker)));
  });

  finishApp(app, logger);
  return app;
}
