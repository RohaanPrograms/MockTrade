#!/usr/bin/env node
/**
 * Replaces seeded prices with real Alpha Vantage quotes, so the offline fallback is close to today's
 * prices (run it the day before a demo).
 *
 *   npm run refresh-seed                 # every seeded ticker (uses one request each!)
 *   npm run refresh-seed -- AAPL MSFT    # only these tickers
 *
 * Requests are spaced 13 s apart to respect the 5-per-minute limit. The free plan allows 25
 * requests a day, so refresh only the tickers you plan to show. The key comes from
 * ALPHA_VANTAGE_API_KEY or from the repository's .env file.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createAlphaVantageProvider, ProviderLimitError } from '../src/providers/alphaVantage.js';

const seedPath = new URL('../seed/stocks.json', import.meta.url);
const envPath = new URL('../../.env', import.meta.url);

function keyFromDotEnv() {
  if (!existsSync(envPath)) return '';
  const line = readFileSync(envPath, 'utf8').split('\n').find((l) => l.startsWith('ALPHA_VANTAGE_API_KEY='));
  return line ? line.slice('ALPHA_VANTAGE_API_KEY='.length).trim().replace(/^"|"$/g, '') : '';
}

const apiKey = process.env.ALPHA_VANTAGE_API_KEY || keyFromDotEnv();
if (!apiKey) {
  console.error('Set ALPHA_VANTAGE_API_KEY (or add it to the repository .env file) first.');
  process.exit(1);
}

const seed = JSON.parse(readFileSync(seedPath, 'utf8'));
const wanted = process.argv.slice(2).map((t) => t.toUpperCase());
const targets = wanted.length ? seed.stocks.filter((s) => wanted.includes(s.symbol)) : seed.stocks;
if (targets.length === 0) {
  console.error(`None of ${wanted.join(', ')} are in the seed file.`);
  process.exit(1);
}

const provider = createAlphaVantageProvider({ apiKey, timeoutMs: 10_000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let updated = 0;

for (const [i, stock] of targets.entries()) {
  if (i > 0) await sleep(13_000);
  try {
    const quote = await provider.getQuote(stock.symbol);
    if (!quote) {
      console.warn(`${stock.symbol}: Alpha Vantage has no quote; left unchanged`);
      continue;
    }
    Object.assign(stock, {
      price: quote.price,
      previousClose: quote.previousClose,
      change: quote.change,
      changePercent: quote.changePercent,
      priceSource: 'alpha-vantage',
      priceDate: quote.latestTradingDay,
    });
    updated += 1;
    console.log(`${stock.symbol}: ${quote.price} (${quote.latestTradingDay})`);
    seed.refreshedAt = new Date().toISOString();
    writeFileSync(seedPath, `${JSON.stringify(seed, null, 2)}\n`); // save after each, in case the quota runs out
  } catch (err) {
    console.error(`${stock.symbol}: ${err.message}`);
    if (err instanceof ProviderLimitError) {
      console.error('Alpha Vantage limit reached; stopping. Prices already saved are kept.');
      break;
    }
  }
}
console.log(`Updated ${updated} of ${targets.length} seeded prices.`);
