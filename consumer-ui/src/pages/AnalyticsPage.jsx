import { api } from '../api.js';
import { Link } from '../router.jsx';
import { useResource } from '../hooks.js';
import { dateTime, money, percent, signedMoney, tone } from '../format.js';
import { Loading, Notice, PageHeader, RequireLogin, ServiceProblem, Stat } from '../components/ui.jsx';

/**
 * S5 page: profit/loss and percentage return (S5-FR1 to FR3). S5 is the least critical service:
 * when it is down this page says so, and every other page keeps working (S5-QR1).
 */
export default function AnalyticsPage() {
  return (
    <div className="page">
      <PageHeader service="analytics-service" title="Performance" subtitle="How your simulated investments are doing: gains, losses and percentage return." />
      <RequireLogin next="/analytics">
        <Analytics />
      </RequireLogin>
    </div>
  );
}

const PALETTE = ['#4f7cff', '#f59e0b', '#14b8a6', '#e85d75', '#8b5cf6', '#22c55e', '#f97316', '#06b6d4'];

function Analytics() {
  const analytics = useResource(() => api('analytics-service', '/analytics/me', { auth: true }), []);

  if (analytics.loading) return <Loading label="Calculating…" />;
  if (analytics.error?.code === 'NO_PORTFOLIO') {
    return (
      <Notice tone="info" title="No portfolio yet" action={<Link className="btn btn-primary" to="/portfolio">Set balance</Link>}>
        Set a starting balance and make a trade to see your performance.
      </Notice>
    );
  }
  if (analytics.error?.service === 'analytics-service' && analytics.error.unavailable) {
    return (
      <Notice tone="warn" title="Analytics is temporarily unavailable" action={<button type="button" className="btn btn-secondary" onClick={() => analytics.reload()}>Try again</button>}>
        The Performance Analytics Service is not running right now. Everything else still works: you can log in, search stocks, trade and <Link to="/portfolio">view your holdings</Link>.
      </Notice>
    );
  }
  if (analytics.error) return <ServiceProblem error={analytics.error} onRetry={analytics.reload} />;

  const a = analytics.data;
  const segments = [...a.holdings.map((h, i) => ({ label: h.ticker, weight: h.weightPercent, color: PALETTE[i % PALETTE.length] })), { label: 'Cash', weight: a.cashWeightPercent, color: '#9aa4b2' }].filter((s) => s.weight > 0);

  return (
    <>
      <div className="stats">
        <Stat label="Total value" value={money(a.totalValue)} detail={`started with ${money(a.startingBalance)}`} />
        <Stat label="Total gain / loss" value={signedMoney(a.totalPL)} detail={`${percent(a.totalReturnPercent)} return`} tone={tone(a.totalPL)} />
        <Stat label="Realized" value={signedMoney(a.realizedPL)} detail="locked in by sales" tone={tone(a.realizedPL)} />
        <Stat label="Unrealized" value={signedMoney(a.unrealizedPL)} detail="on shares you still hold" tone={tone(a.unrealizedPL)} />
      </div>
      {a.anyPriceStale && <Notice tone="warn">Some prices used here are possibly out of date because live data is unavailable.</Notice>}

      <section className="card">
        <h2 className="card-title">Allocation</h2>
        <div className="allocation-bar" role="img" aria-label={segments.map((s) => `${s.label} ${s.weight}%`).join(', ')}>
          {segments.map((s) => (
            <span key={s.label} style={{ width: `${s.weight}%`, background: s.color }} title={`${s.label}: ${s.weight}%`} />
          ))}
        </div>
        <ul className="legend">
          {segments.map((s) => (
            <li key={s.label}>
              <span className="swatch" style={{ background: s.color }} /> {s.label} <span className="muted">{s.weight.toFixed(1)}%</span>
            </li>
          ))}
        </ul>
        {(a.bestPerformer || a.worstPerformer) && (
          <div className="performers">
            {a.bestPerformer && (
              <div>
                Best performer: <strong className="ticker">{a.bestPerformer.ticker}</strong> <span className={`tone-${tone(a.bestPerformer.returnPercent)}`}>{percent(a.bestPerformer.returnPercent)}</span>
              </div>
            )}
            {a.worstPerformer && (
              <div>
                Worst performer: <strong className="ticker">{a.worstPerformer.ticker}</strong> <span className={`tone-${tone(a.worstPerformer.returnPercent)}`}>{percent(a.worstPerformer.returnPercent)}</span>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="card-title">By holding</h2>
        {a.holdings.length === 0 ? (
          <p className="muted">You hold only cash right now.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th className="right">Shares</th>
                  <th className="right">Cost basis</th>
                  <th className="right">Market value</th>
                  <th className="right">Gain / loss</th>
                  <th className="right">Return</th>
                  <th className="right">Weight</th>
                </tr>
              </thead>
              <tbody>
                {a.holdings.map((h) => (
                  <tr key={h.ticker}>
                    <td>
                      <Link className="ticker" to={`/stocks/${h.ticker}`}>
                        {h.ticker}
                      </Link>
                    </td>
                    <td className="right">{h.quantity}</td>
                    <td className="right">{money(h.totalCost)}</td>
                    <td className="right">{money(h.marketValue)}</td>
                    <td className={`right tone-${tone(h.unrealizedPL)}`}>{signedMoney(h.unrealizedPL)}</td>
                    <td className={`right tone-${tone(h.returnPercent)}`}>{percent(h.returnPercent)}</td>
                    <td className="right">{h.weightPercent.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">
          Total gain/loss = total value − starting balance = realized + unrealized. Calculated {dateTime(a.calculatedAt)} from holdings and prices supplied by the Portfolio Service.
        </p>
      </section>
    </>
  );
}
