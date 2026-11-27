import express from 'express';
import { applyCommonMiddleware, finishApp, requireUser } from '@mocktrade/shared-lib';
import { analysePortfolio } from './analytics.js';

/**
 * S5 Performance Analytics Service (PR2 Section 5.2):
 *   GET /analytics/me   profit/loss, percentage return and allocation (S5-FR1, FR2, FR3)
 *
 * S5 is the least critical service: nothing else depends on it, so when it is down users can still
 * log in, search, trade and view holdings (S5-QR1); the consumer shows "temporarily unavailable".
 */
export function createAnalyticsApp({ portfolioClient, verifyToken, logger, allowedOrigins = '*' }) {
  const app = express();
  applyCommonMiddleware(app, express, { logger, allowedOrigins });

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'analytics-service', dependsOn: ['portfolio-service'] });
  });

  app.get('/analytics/me', requireUser(verifyToken), async (req, res) => {
    const value = await portfolioClient.getValue(req.token);
    res.json(analysePortfolio(value));
  });

  finishApp(app, logger);
  return app;
}
