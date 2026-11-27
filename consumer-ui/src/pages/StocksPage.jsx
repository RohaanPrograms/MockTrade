import { useState } from 'react';
import { api } from '../api.js';
import { Link, navigate } from '../router.jsx';
import { useResource } from '../hooks.js';
import { count, money, percent, tone } from '../format.js';
import { Loading, Notice, PageHeader, ServiceProblem, StaleBadge } from '../components/ui.jsx';

/** S2 page: search by ticker (S2-FR1) and open a stock to see its price and company information. */
export default function StocksPage({ ticker }) {
  return ticker ? <StockDetail ticker={ticker.toUpperCase()} /> : <StockSearch />;
}

function StockSearch() {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const search = useResource(() => api('stock-service', `/stocks/search?ticker=${encodeURIComponent(query)}`), [query]);

  return (
    <div className="page">
      <PageHeader service="stock-service" title="Stocks" subtitle="Search by ticker symbol or company name. Prices come from Alpha Vantage." />
      <form
        className="search-bar"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const value = input.trim();
          if (/^[A-Za-z0-9.-]{1,15}$/.test(value) && search.data?.results?.some((r) => r.symbol === value.toUpperCase())) {
            navigate(`/stocks/${value.toUpperCase()}`);
          } else {
            setQuery(value);
          }
        }}
      >
        <input type="search" aria-label="Search stocks" placeholder="Ticker or company, e.g. AAPL or Microsoft" value={input} onChange={(e) => setInput(e.target.value)} />
        <button type="submit" className="btn btn-primary">
          Search
        </button>
      </form>

      {search.loading && <Loading label="Searching…" />}
      <ServiceProblem error={search.error} onRetry={search.reload} />
      {search.data && (
        <>
          <div className="results-heading">{query ? `Results for “${search.data.query}”` : 'Popular stocks'}</div>
          {search.data.note && <Notice tone={search.data.source === 'none' ? 'warn' : 'info'}>{search.data.note}</Notice>}
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Ticker</th>
                  <th>Company</th>
                  <th>Exchange / region</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {search.data.results.map((r) => (
                  <tr key={r.symbol} className="clickable" onClick={() => navigate(`/stocks/${r.symbol}`)}>
                    <td>
                      <Link to={`/stocks/${r.symbol}`} className="ticker" onClick={(e) => e.stopPropagation()}>
                        {r.symbol}
                      </Link>
                    </td>
                    <td>{r.name}</td>
                    <td className="muted">{[r.exchange, r.region].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="right">
                      <span className="link-like">View →</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function StockDetail({ ticker }) {
  const stock = useResource(() => api('stock-service', `/stocks/${encodeURIComponent(ticker)}`), [ticker]);
  const s = stock.data;
  const q = s?.quote;

  return (
    <div className="page">
      <PageHeader service="stock-service" title={s ? `${s.name}` : ticker} subtitle={s ? [ticker, s.exchange].filter(Boolean).join(' · ') : 'Loading stock information…'}>
        <Link to="/stocks" className="btn btn-secondary">
          ← All stocks
        </Link>
      </PageHeader>

      {stock.loading && <Loading />}
      {stock.error?.code === 'UNKNOWN_TICKER' ? (
        <Notice tone="error" title="Unknown ticker">
          {stock.error.message} Check the symbol and try again.
        </Notice>
      ) : (
        <ServiceProblem error={stock.error} onRetry={stock.reload} />
      )}

      {s && (
        <div className="detail-grid">
          <div className="card price-card">
            {q ? (
              <>
                <div className="price-row">
                  <span className="price">{money(q.price)}</span>
                  {q.change !== null && q.change !== undefined && (
                    <span className={`change tone-${tone(q.change)}`}>
                      {q.change > 0 ? '+' : ''}
                      {q.change.toFixed(2)} ({percent(q.changePercent)})
                    </span>
                  )}
                </div>
                <div className="price-meta">
                  <StaleBadge quote={q} />
                  <span className="muted">
                    {q.stale ? 'Shown so you can keep using MockTrade while live data is unavailable.' : `Live price${q.latestTradingDay ? ` · trading day ${q.latestTradingDay}` : ''}`}
                  </span>
                </div>
                <dl className="facts compact">
                  <Fact label="Open" value={money(q.open)} />
                  <Fact label="High" value={money(q.high)} />
                  <Fact label="Low" value={money(q.low)} />
                  <Fact label="Previous close" value={money(q.previousClose)} />
                  <Fact label="Volume" value={count(q.volume)} />
                </dl>
              </>
            ) : (
              <Notice tone="warn" title="No price right now">
                {s.quoteError?.message ?? 'The price is unavailable.'}
              </Notice>
            )}
            <div className="button-row">
              <button type="button" className="btn btn-buy" disabled={!q} onClick={() => navigate(`/trade?ticker=${ticker}&side=buy`)}>
                Buy
              </button>
              <button type="button" className="btn btn-sell" disabled={!q} onClick={() => navigate(`/trade?ticker=${ticker}&side=sell`)}>
                Sell
              </button>
            </div>
          </div>

          <div className="card">
            <h2 className="card-title">About {s.name}</h2>
            {s.description ? <p>{s.description}</p> : <p className="muted">No company description is available.</p>}
            <dl className="facts">
              <Fact label="Sector" value={s.sector} />
              <Fact label="Industry" value={s.industry} />
              <Fact label="Exchange" value={s.exchange} />
              <Fact label="Country" value={s.country} />
              <Fact label="Currency" value={s.currency} />
              {s.marketCap ? <Fact label="Market cap" value={money(s.marketCap)} /> : null}
              {s.peRatio ? <Fact label="P/E ratio" value={s.peRatio} /> : null}
              {s.week52High ? <Fact label="52-week range" value={`${money(s.week52Low)} – ${money(s.week52High)}`} /> : null}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function Fact({ label, value }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>{value ?? '—'}</dd>
    </div>
  );
}
