/**
 * Portfolio value from holdings and current prices (S4-FR4). Profit/loss and returns are S5's job;
 * S4 supplies the priced holdings and its own realized P/L records for S5 to use (S5-QR2).
 */
const r4 = (value) => Math.round(value * 10_000) / 10_000;

export function valuePortfolio(portfolio, quotes, now = new Date()) {
  const holdings = portfolio.holdings.map((holding) => {
    const quote = quotes[holding.ticker];
    return {
      ...holding,
      price: quote.price,
      marketValue: r4(holding.quantity * quote.price),
      priceStale: Boolean(quote.stale),
      priceSource: quote.source ?? null,
      priceAsOf: quote.asOf ?? null,
    };
  });
  const holdingsValue = r4(holdings.reduce((sum, h) => sum + h.marketValue, 0));
  return {
    cash: portfolio.cash,
    startingBalance: portfolio.startingBalance,
    holdingsValue,
    totalValue: r4(portfolio.cash + holdingsValue),
    realizedPL: portfolio.realizedPL,
    tradeCount: portfolio.tradeCount,
    holdings,
    anyPriceStale: holdings.some((h) => h.priceStale),
    valuedAt: now.toISOString(),
  };
}
