import express from 'express';
import {
  ApiError,
  applyCommonMiddleware,
  finishApp,
  normaliseTicker,
  parsePositiveInt,
  REQUEST_ID_PATTERN,
  requireServiceKey,
  requireUser,
} from '@mocktrade/shared-lib';
import { valuePortfolio } from './valuation.js';

/**
 * S4 Portfolio Service (PR2 Section 5.2):
 *   POST /portfolios                          set (or reset) the starting balance (S4-FR6)
 *   GET  /portfolios/me                       cash and holdings (S4-FR1, FR2, FR3)
 *   GET  /portfolios/me/value                 holdings priced through S2 (S4-FR4)
 *   GET  /portfolios/me/trades                trade history
 *   POST /internal/portfolios/:userId/trades  atomic trade; S3 only, needs the service key (S4-FR5, FR7)
 *
 * The user ID always comes from the verified token, never from the client (S4-QR2 user isolation).
 */
const MIN_BALANCE = 100;
const MAX_BALANCE = 10_000_000;

function parseStartingBalance(value) {
  const amount = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < MIN_BALANCE || amount > MAX_BALANCE) {
    throw new ApiError(400, 'INVALID_STARTING_BALANCE', `Choose a starting balance between $${MIN_BALANCE} and $${MAX_BALANCE.toLocaleString('en-US')}.`);
  }
  return Math.round(amount * 100) / 100;
}

function parseTrade(body = {}) {
  if (body.side !== 'buy' && body.side !== 'sell') throw new ApiError(400, 'INVALID_SIDE', 'side must be "buy" or "sell".');
  const ticker = normaliseTicker(body.ticker);
  if (!ticker) throw new ApiError(400, 'INVALID_TICKER', 'ticker is not a valid symbol.');
  const quantity = parsePositiveInt(body.quantity, { max: 1_000_000 });
  if (!quantity) throw new ApiError(400, 'INVALID_QUANTITY', 'quantity must be a whole number of shares from 1 to 1,000,000.');
  const price = Number(body.price);
  if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) throw new ApiError(400, 'INVALID_PRICE', 'price must be a positive number.');
  if (typeof body.requestId !== 'string' || !REQUEST_ID_PATTERN.test(body.requestId)) {
    throw new ApiError(400, 'INVALID_REQUEST_ID', 'requestId must be 8-64 letters, digits, dashes or underscores.');
  }
  return { side: body.side, ticker, quantity, price: Math.round(price * 10_000) / 10_000, requestId: body.requestId, priceStale: body.priceStale === true };
}

export function createPortfolioApp({ portfolios, quotes, verifyToken, serviceKey, logger, allowedOrigins = '*', health = async () => ({}) }) {
  const app = express();
  applyCommonMiddleware(app, express, { logger, allowedOrigins });
  const authenticated = requireUser(verifyToken);
  const servicesOnly = requireServiceKey(serviceKey);

  const portfolioOr404 = async (userId) => {
    const portfolio = await portfolios.getPortfolio(userId);
    if (!portfolio) throw new ApiError(404, 'NO_PORTFOLIO', 'You have not set a starting balance yet.');
    return portfolio;
  };

  app.get('/health', async (req, res) => {
    res.json({ status: 'ok', service: 'portfolio-service', ...(await health()) });
  });

  app.post('/portfolios', authenticated, async (req, res) => {
    const amount = parseStartingBalance(req.body?.startingBalance);
    const reset = req.body?.reset === true;
    await portfolios.createPortfolio(req.user.id, amount, { reset });
    logger.info(`${reset ? 'Reset' : 'Created'} portfolio for ${req.user.username} with $${amount}`);
    res.status(201).json(await portfolioOr404(req.user.id));
  });

  app.get('/portfolios/me', authenticated, async (req, res) => {
    res.json(await portfolioOr404(req.user.id));
  });

  app.get('/portfolios/me/value', authenticated, async (req, res) => {
    const portfolio = await portfolioOr404(req.user.id);
    const tickers = portfolio.holdings.map((h) => h.ticker);
    const prices = tickers.length > 0 ? await quotes.getQuotes(tickers) : {};
    res.json(valuePortfolio(portfolio, prices));
  });

  app.get('/portfolios/me/trades', authenticated, async (req, res) => {
    await portfolioOr404(req.user.id);
    const limit = parsePositiveInt(req.query.limit, { max: 100 }) ?? 20;
    res.json({ trades: await portfolios.listTrades(req.user.id, limit) });
  });

  app.post('/internal/portfolios/:userId/trades', servicesOnly, async (req, res) => {
    const userId = req.params.userId;
    if (!userId || userId.length > 100) throw new ApiError(400, 'INVALID_USER', 'Unknown user.');
    const trade = parseTrade(req.body);
    const result = await portfolios.applyTrade(userId, trade);
    logger.info(`${result.replayed ? 'Replayed' : 'Applied'} trade ${trade.requestId}: ${trade.side} ${trade.quantity} ${trade.ticker} @ ${trade.price} for user ${userId}`);
    res.status(result.replayed ? 200 : 201).json(result);
  });

  finishApp(app, logger);
  return app;
}
