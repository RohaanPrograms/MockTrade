import { useState } from 'react';
import { api } from '../api.js';
import { Link, navigate } from '../router.jsx';
import { useResource } from '../hooks.js';
import { dateTime, money, signedMoney, tone } from '../format.js';
import { Loading, Notice, PageHeader, RequireLogin, ServiceProblem, Stat, StaleBadge } from '../components/ui.jsx';

/**
 * S4 page: starting balance (S4-FR6), cash and holdings (S4-FR1 to FR3), value (S4-FR4) and trades.
 * Holdings come straight from S4; only the value needs S2, so if S2 is down the holdings stay visible.
 */
export default function PortfolioPage() {
  return (
    <div className="page">
      <PageHeader service="portfolio-service" title="Your portfolio" subtitle="Virtual cash, holdings and trade history. Values use the latest available prices." />
      <RequireLogin next="/portfolio">
        <Portfolio />
      </RequireLogin>
    </div>
  );
}

function Portfolio() {
  const portfolio = useResource(() => api('portfolio-service', '/portfolios/me', { auth: true }), []);
  const hasPortfolio = Boolean(portfolio.data);
  const value = useResource(() => (hasPortfolio ? api('portfolio-service', '/portfolios/me/value', { auth: true }) : Promise.resolve(null)), [hasPortfolio, portfolio.data?.updatedAt]);
  const trades = useResource(() => (hasPortfolio ? api('portfolio-service', '/portfolios/me/trades?limit=15', { auth: true }) : Promise.resolve(null)), [hasPortfolio, portfolio.data?.updatedAt]);
  const [resetting, setResetting] = useState(false);

  if (portfolio.loading && !portfolio.data) return <Loading />;
  if (portfolio.error?.code === 'NO_PORTFOLIO') return <StartingBalance onDone={() => portfolio.reload()} />;
  if (portfolio.error) return <ServiceProblem error={portfolio.error} onRetry={portfolio.reload} />;

  const p = portfolio.data;
  const v = value.data;
  const priced = new Map((v?.holdings ?? []).map((h) => [h.ticker, h]));

  return (
    <>
      <div className="stats">
        <Stat label="Total value" value={v ? money(v.totalValue) : value.loading ? '…' : '—'} detail={v ? `${signedMoney(v.totalValue - p.startingBalance)} since start` : null} tone={v ? tone(v.totalValue - p.startingBalance) : undefined} />
        <Stat label="Cash" value={money(p.cash)} />
        <Stat label="Holdings value" value={v ? money(v.holdingsValue) : value.loading ? '…' : '—'} />
        <Stat label="Starting balance" value={money(p.startingBalance)} detail={`${p.tradeCount} trade${p.tradeCount === 1 ? '' : 's'}`} />
      </div>

      {value.error && (
        <ServiceProblem
          error={value.error}
          onRetry={value.reload}
          title={value.error.code === 'STOCK_DATA_UNAVAILABLE' ? 'Stock data unavailable: values cannot be shown right now' : undefined}
        />
      )}
      {v?.anyPriceStale && <Notice tone="warn">Some prices are possibly out of date because live data is unavailable. They are marked below.</Notice>}

      <section className="card">
        <div className="card-head">
          <h2 className="card-title">Holdings</h2>
          <div className="button-row">
            <Link className="btn btn-primary btn-small" to="/trade">
              New trade
            </Link>
            <Link className="btn btn-secondary btn-small" to="/analytics">
              Performance →
            </Link>
          </div>
        </div>
        {p.holdings.length === 0 ? (
          <p className="muted">
            You have no shares yet. <Link to="/stocks">Find a stock</Link> to buy.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th className="right">Shares</th>
                  <th className="right">Average cost</th>
                  <th className="right">Price</th>
                  <th className="right">Market value</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {p.holdings.map((h) => {
                  const pricedHolding = priced.get(h.ticker);
                  return (
                    <tr key={h.ticker}>
                      <td>
                        <Link className="ticker" to={`/stocks/${h.ticker}`}>
                          {h.ticker}
                        </Link>
                      </td>
                      <td className="right">{h.quantity}</td>
                      <td className="right">{money(h.averageCost)}</td>
                      <td className="right">
                        {pricedHolding ? money(pricedHolding.price) : '—'}{' '}
                        {pricedHolding?.priceStale && <StaleBadge quote={{ stale: true, source: pricedHolding.priceSource, asOf: pricedHolding.priceAsOf }} />}
                      </td>
                      <td className="right">{pricedHolding ? money(pricedHolding.marketValue) : '—'}</td>
                      <td className="right">
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => navigate(`/trade?ticker=${h.ticker}&side=sell`)}>
                          Sell
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">Recent trades</h2>
        {trades.error && <ServiceProblem error={trades.error} />}
        {trades.data?.trades?.length === 0 && <p className="muted">No trades yet.</p>}
        {trades.data?.trades?.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Side</th>
                  <th>Ticker</th>
                  <th className="right">Shares</th>
                  <th className="right">Price</th>
                  <th className="right">Total</th>
                  <th className="right">Realized P/L</th>
                </tr>
              </thead>
              <tbody>
                {trades.data.trades.map((t) => (
                  <tr key={t.requestId}>
                    <td className="muted">{dateTime(t.executedAt)}</td>
                    <td>
                      <span className={`badge ${t.side === 'buy' ? 'badge-buy' : 'badge-sell'}`}>{t.side}</span>
                    </td>
                    <td className="ticker">{t.ticker}</td>
                    <td className="right">{t.quantity}</td>
                    <td className="right">
                      {money(t.price)} {t.priceStale && <span className="badge badge-warn" title="The price used was possibly out of date">stale</span>}
                    </td>
                    <td className="right">{money(t.total)}</td>
                    <td className={`right tone-${tone(t.realizedPL ?? 0)}`}>{t.realizedPL === null ? '—' : signedMoney(t.realizedPL)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card subtle">
        {resetting ? (
          <StartingBalance reset onDone={() => { setResetting(false); portfolio.reload(); }} onCancel={() => setResetting(false)} />
        ) : (
          <div className="card-head">
            <div>
              <h2 className="card-title">Start over</h2>
              <p className="muted">Resetting deletes your holdings and trade history and gives you a new starting balance.</p>
            </div>
            <button type="button" className="btn btn-secondary" onClick={() => setResetting(true)}>
              Reset portfolio…
            </button>
          </div>
        )}
      </section>
    </>
  );
}

const PRESETS = [10_000, 50_000, 100_000];

function StartingBalance({ reset = false, onDone, onCancel }) {
  const [amount, setAmount] = useState('10000');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('portfolio-service', '/portfolios', { method: 'POST', auth: true, body: { startingBalance: Number(amount), reset } });
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={reset ? 'form' : 'card form'} onSubmit={submit}>
      <h2 className="card-title">{reset ? 'Reset your portfolio' : 'Choose your starting balance'}</h2>
      <p className="muted">{reset ? 'This permanently deletes your holdings and trades.' : 'This is the virtual cash you start trading with. You can reset it later.'}</p>
      <div className="preset-row">
        {PRESETS.map((preset) => (
          <button key={preset} type="button" className={`chip ${Number(amount) === preset ? 'active' : ''}`} onClick={() => setAmount(String(preset))}>
            {money(preset).replace('.00', '')}
          </button>
        ))}
      </div>
      <label>
        Amount (USD)
        <input type="number" min="100" max="10000000" step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <ServiceProblem error={error} />
      <div className="button-row">
        <button type="submit" className={`btn ${reset ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
          {busy ? 'Saving…' : reset ? `Reset with ${money(Number(amount) || 0)}` : `Start with ${money(Number(amount) || 0)}`}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
