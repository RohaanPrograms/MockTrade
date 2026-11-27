/**
 * Portfolio repository: the only code that touches the portfolio database (connector C4).
 *
 * applyTrade() is the atomic trade operation (S4-FR7, ASR6). In ONE database transaction it:
 *   1. locks the user's portfolio row (concurrent trades for one user run one after another),
 *   2. returns the earlier result if this request ID was already processed (S3-QR5, safe retry),
 *   3. checks funds (buy) or shares (sell) and rejects without changes if they are insufficient,
 *   4. updates cash and holdings, and records the trade with its request ID.
 * Any failure rolls everything back, so a trade either completes or leaves cash AND holdings unchanged.
 * Because cash and holdings both live here, no distributed transaction is needed (PR2 Section 7.5).
 */
import { ApiError } from '@mocktrade/shared-lib';

export async function migrate(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS portfolios (
      user_id          TEXT PRIMARY KEY,
      cash             NUMERIC(18,4) NOT NULL CHECK (cash >= 0),
      starting_balance NUMERIC(18,4) NOT NULL CHECK (starting_balance > 0),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS holdings (
      user_id    TEXT NOT NULL REFERENCES portfolios(user_id) ON DELETE CASCADE,
      ticker     TEXT NOT NULL,
      quantity   INTEGER NOT NULL CHECK (quantity > 0),
      total_cost NUMERIC(18,4) NOT NULL CHECK (total_cost >= 0),
      PRIMARY KEY (user_id, ticker)
    );
    CREATE TABLE IF NOT EXISTS trades (
      user_id     TEXT NOT NULL REFERENCES portfolios(user_id) ON DELETE CASCADE,
      request_id  TEXT NOT NULL,
      side        TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
      ticker      TEXT NOT NULL,
      quantity    INTEGER NOT NULL CHECK (quantity > 0),
      price       NUMERIC(18,4) NOT NULL CHECK (price > 0),
      total       NUMERIC(18,4) NOT NULL,
      realized_pl NUMERIC(18,4),
      price_stale BOOLEAN NOT NULL DEFAULT false,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, request_id)
    );
    CREATE INDEX IF NOT EXISTS trades_by_user_time ON trades (user_id, created_at DESC);
  `);
}

const num = (value) => (value === null || value === undefined ? null : Number(value));
const r4 = (value) => Math.round(value * 10_000) / 10_000;
const usd = (value) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

const toHolding = (row) => {
  const quantity = Number(row.quantity);
  const totalCost = num(row.total_cost);
  return { ticker: row.ticker, quantity, totalCost, averageCost: r4(totalCost / quantity) };
};

const toTrade = (row) => ({
  requestId: row.request_id,
  side: row.side,
  ticker: row.ticker,
  quantity: Number(row.quantity),
  price: num(row.price),
  total: num(row.total),
  realizedPL: num(row.realized_pl),
  priceStale: row.price_stale,
  executedAt: new Date(row.created_at).toISOString(),
});

export function createPortfolioRepository(db) {
  async function snapshot(client, userId, ticker) {
    const { rows: [portfolio] } = await client.query('SELECT cash FROM portfolios WHERE user_id = $1', [userId]);
    const { rows: [holding] } = await client.query('SELECT * FROM holdings WHERE user_id = $1 AND ticker = $2', [userId, ticker]);
    return { cash: num(portfolio.cash), holding: holding ? toHolding(holding) : { ticker, quantity: 0, totalCost: 0, averageCost: 0 } };
  }

  async function findTrade(client, userId, requestId) {
    const { rows: [row] } = await client.query('SELECT * FROM trades WHERE user_id = $1 AND request_id = $2', [userId, requestId]);
    return row ? toTrade(row) : null;
  }

  async function applyTradeOnce(userId, { requestId, side, ticker, quantity, price, priceStale = false }) {
    return db.transaction(async (client) => {
      // 1. Lock this user's portfolio row.
      const { rows: [portfolio] } = await client.query('SELECT cash FROM portfolios WHERE user_id = $1 FOR UPDATE', [userId]);
      if (!portfolio) throw new ApiError(404, 'NO_PORTFOLIO', 'Set a starting balance on the Portfolio page before trading.');

      // 2. Seen this request ID? Return the earlier result instead of trading twice.
      const previous = await findTrade(client, userId, requestId);
      if (previous) {
        if (previous.side !== side || previous.ticker !== ticker || previous.quantity !== quantity) {
          throw new ApiError(409, 'REQUEST_ID_REUSED', 'This request ID was already used for a different trade. Start a new trade instead.');
        }
        return { replayed: true, trade: previous, ...(await snapshot(client, userId, previous.ticker)) };
      }

      const priceText = price.toFixed(4);
      let costRemoved = null;

      if (side === 'buy') {
        // 3 + 4. The cash check and the update are one statement: no gap for a second buy to slip through.
        const { rowCount } = await client.query(
          `UPDATE portfolios SET cash = cash - ($2::numeric * $3::integer), updated_at = now()
            WHERE user_id = $1 AND cash >= ($2::numeric * $3::integer)`,
          [userId, priceText, quantity],
        );
        if (rowCount === 0) {
          const cost = r4(price * quantity);
          throw new ApiError(409, 'INSUFFICIENT_FUNDS', `Not enough virtual cash: ${quantity.toLocaleString('en-US')} × ${usd(price)} = ${usd(cost)}, but you have ${usd(num(portfolio.cash))}.`, {
            cash: num(portfolio.cash),
            cost,
          });
        }
        await client.query(
          `INSERT INTO holdings (user_id, ticker, quantity, total_cost) VALUES ($1, $2, $3, $4::numeric * $3::integer)
           ON CONFLICT (user_id, ticker) DO UPDATE
             SET quantity = holdings.quantity + EXCLUDED.quantity, total_cost = holdings.total_cost + EXCLUDED.total_cost`,
          [userId, ticker, quantity, priceText],
        );
      } else {
        const { rows: [holding] } = await client.query(
          `SELECT quantity, total_cost, ROUND(total_cost * $3::numeric / quantity, 4) AS proportional_cost
             FROM holdings WHERE user_id = $1 AND ticker = $2 FOR UPDATE`,
          [userId, ticker, quantity],
        );
        const owned = holding ? Number(holding.quantity) : 0;
        if (owned < quantity) {
          throw new ApiError(409, 'INSUFFICIENT_SHARES', `You own ${owned} ${ticker} share${owned === 1 ? '' : 's'}, so you cannot sell ${quantity}.`, { owned });
        }
        // Average-cost method: the shares sold take their proportional part of the cost basis.
        costRemoved = owned === quantity ? holding.total_cost : holding.proportional_cost;
        if (owned === quantity) {
          await client.query('DELETE FROM holdings WHERE user_id = $1 AND ticker = $2', [userId, ticker]);
        } else {
          await client.query(
            'UPDATE holdings SET quantity = quantity - $3, total_cost = total_cost - $4::numeric WHERE user_id = $1 AND ticker = $2',
            [userId, ticker, quantity, costRemoved],
          );
        }
        await client.query(
          'UPDATE portfolios SET cash = cash + ($2::numeric * $3::integer), updated_at = now() WHERE user_id = $1',
          [userId, priceText, quantity],
        );
      }

      // 4. Record the request ID with the trade, in the same transaction.
      const { rows: [row] } = await client.query(
        `INSERT INTO trades (user_id, request_id, side, ticker, quantity, price, total, realized_pl, price_stale)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $6::numeric * $5::integer,
                 CASE WHEN $3 = 'sell' THEN ($6::numeric * $5::integer) - $7::numeric END, $8)
         RETURNING *`,
        [userId, requestId, side, ticker, quantity, priceText, costRemoved ?? '0', priceStale],
      );
      return { replayed: false, trade: toTrade(row), ...(await snapshot(client, userId, ticker)) };
    });
  }

  return {
    async getPortfolio(userId) {
      const { rows: [portfolio] } = await db.query('SELECT * FROM portfolios WHERE user_id = $1', [userId]);
      if (!portfolio) return null;
      const { rows: holdings } = await db.query('SELECT * FROM holdings WHERE user_id = $1 ORDER BY ticker', [userId]);
      const { rows: [totals] } = await db.query(
        'SELECT COALESCE(SUM(realized_pl), 0) AS realized, COUNT(*) AS trades FROM trades WHERE user_id = $1',
        [userId],
      );
      return {
        userId,
        cash: num(portfolio.cash),
        startingBalance: num(portfolio.starting_balance),
        realizedPL: num(totals.realized),
        tradeCount: Number(totals.trades),
        holdings: holdings.map(toHolding),
        createdAt: new Date(portfolio.created_at).toISOString(),
        updatedAt: new Date(portfolio.updated_at).toISOString(),
      };
    },

    /** Creates the portfolio with a starting balance (S4-FR6), or resets it when reset is true. */
    async createPortfolio(userId, startingBalance, { reset = false } = {}) {
      const amount = startingBalance.toFixed(2);
      try {
        await db.transaction(async (client) => {
          const { rows: [existing] } = await client.query('SELECT user_id FROM portfolios WHERE user_id = $1 FOR UPDATE', [userId]);
          if (existing && !reset) {
            throw new ApiError(409, 'PORTFOLIO_EXISTS', 'You already have a portfolio. Reset it to start again with a new balance.');
          }
          if (existing) {
            await client.query('DELETE FROM trades WHERE user_id = $1', [userId]);
            await client.query('DELETE FROM holdings WHERE user_id = $1', [userId]);
            await client.query(
              'UPDATE portfolios SET cash = $2, starting_balance = $2, created_at = now(), updated_at = now() WHERE user_id = $1',
              [userId, amount],
            );
          } else {
            await client.query('INSERT INTO portfolios (user_id, cash, starting_balance) VALUES ($1, $2, $2)', [userId, amount]);
          }
        });
      } catch (err) {
        if (err.code === '23505') throw new ApiError(409, 'PORTFOLIO_EXISTS', 'You already have a portfolio.');
        throw err;
      }
    },

    async applyTrade(userId, trade) {
      try {
        return await applyTradeOnce(userId, trade);
      } catch (err) {
        // Two copies of one request racing: the loser hits the primary key, so return the winner's result.
        if (err.code === '23505') {
          const previous = await db.transaction((client) => findTrade(client, userId, trade.requestId));
          if (previous) return { replayed: true, trade: previous, ...(await db.transaction((client) => snapshot(client, userId, previous.ticker))) };
        }
        throw err;
      }
    },

    async listTrades(userId, limit = 20) {
      const { rows } = await db.query('SELECT * FROM trades WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, limit]);
      return rows.map(toTrade);
    },
  };
}
