/**
 * Performance calculations (S5-FR1, FR2). The input is S4's priced portfolio, so every number uses
 * the holdings and prices supplied by the owning services (S5-QR2).
 *
 *   total P/L            = total value − starting balance
 *   total return %       = total P/L ÷ starting balance × 100
 *   unrealized P/L       = market value − cost basis, for shares still held
 *   realized P/L         = gains and losses already locked in by sales (recorded by S4)
 *   total P/L            = realized P/L + unrealized P/L   (the two views always agree)
 */
const r2 = (value) => Math.round(value * 100) / 100;
const r4 = (value) => Math.round(value * 10_000) / 10_000;
const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);

export function analysePortfolio(value, now = new Date()) {
  const { cash, startingBalance, holdingsValue, totalValue, realizedPL = 0 } = value;

  const holdings = value.holdings
    .map((h) => {
      const unrealizedPL = r4(h.marketValue - h.totalCost);
      return {
        ticker: h.ticker,
        quantity: h.quantity,
        averageCost: h.averageCost,
        price: h.price,
        totalCost: h.totalCost,
        marketValue: h.marketValue,
        unrealizedPL,
        returnPercent: h.totalCost > 0 ? r2((unrealizedPL / h.totalCost) * 100) : 0,
        weightPercent: totalValue > 0 ? r2((h.marketValue / totalValue) * 100) : 0,
        priceStale: Boolean(h.priceStale),
      };
    })
    .sort((a, b) => b.marketValue - a.marketValue);

  const totalPL = r4(totalValue - startingBalance);
  const byReturn = [...holdings].sort((a, b) => b.returnPercent - a.returnPercent);
  const spread = holdings.length > 1 && byReturn[0].returnPercent !== byReturn.at(-1).returnPercent;
  const pick = (h) => h && { ticker: h.ticker, returnPercent: h.returnPercent, unrealizedPL: h.unrealizedPL };

  return {
    startingBalance,
    totalValue,
    cash,
    holdingsValue,
    totalPL,
    totalReturnPercent: startingBalance > 0 ? r2((totalPL / startingBalance) * 100) : 0,
    realizedPL: r4(realizedPL),
    unrealizedPL: r4(sum(holdings, (h) => h.unrealizedPL)),
    investedCost: r4(sum(holdings, (h) => h.totalCost)),
    cashWeightPercent: totalValue > 0 ? r2((cash / totalValue) * 100) : 100,
    holdings,
    // Only meaningful when the holdings actually differ.
    bestPerformer: spread ? pick(byReturn[0]) : null,
    worstPerformer: spread ? pick(byReturn.at(-1)) : null,
    tradeCount: value.tradeCount ?? null,
    anyPriceStale: Boolean(value.anyPriceStale),
    pricedAt: value.valuedAt ?? null,
    calculatedAt: now.toISOString(),
  };
}
