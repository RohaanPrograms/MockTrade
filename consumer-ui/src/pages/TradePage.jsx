import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Link, useRoute } from '../router.jsx';
import { useResource } from '../hooks.js';
import { money, newRequestId } from '../format.js';
import { Notice, PageHeader, RequireLogin, ServiceProblem, StaleBadge } from '../components/ui.jsx';

/**
 * S3 page: buy and sell (S3-FR1, FR2). Each attempt carries a request ID. If the outcome is unknown
 * (for example the Portfolio Service answered too slowly), "Retry safely" sends the SAME request ID,
 * and S4 guarantees it is executed at most once (S3-QR5).
 */
const TICKER = /^[A-Za-z0-9][A-Za-z0-9.-]{0,14}$/;

export default function TradePage() {
  const { params, href } = useRoute();
  return (
    <div className="page narrow">
      <PageHeader service="trading-service" title="Trade" subtitle="Buy or sell shares with your virtual cash. Trades are checked and applied in one step, so they never half-complete." />
      <RequireLogin next={href}>
        <TradeForm key={`${params.ticker ?? ''}-${params.side ?? ''}`} initialTicker={params.ticker ?? ''} initialSide={params.side === 'sell' ? 'sell' : 'buy'} />
      </RequireLogin>
    </div>
  );
}

function TradeForm({ initialTicker, initialSide }) {
  const [side, setSide] = useState(initialSide);
  const [ticker, setTicker] = useState(initialTicker.toUpperCase());
  const [quantity, setQuantity] = useState('1');
  const [debouncedTicker, setDebouncedTicker] = useState(initialTicker.toUpperCase());
  const [pendingRequestId, setPendingRequestId] = useState(null); // kept while the outcome is unknown
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null); // { kind: 'done' | 'rejected' | 'unknown', ... }

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedTicker(ticker.trim().toUpperCase()), 450);
    return () => clearTimeout(timer);
  }, [ticker]);

  const validTicker = TICKER.test(debouncedTicker);
  const quote = useResource(
    () => (validTicker ? api('stock-service', `/stocks/${encodeURIComponent(debouncedTicker)}/quote?maxWaitMs=2500`) : Promise.resolve(null)),
    [debouncedTicker, validTicker],
  );
  const portfolio = useResource(() => api('portfolio-service', '/portfolios/me', { auth: true }), []);

  const qty = Number(quantity);
  const qtyValid = Number.isInteger(qty) && qty > 0 && qty <= 1_000_000;
  const estimate = quote.data && qtyValid ? quote.data.price * qty : null;
  const owned = useMemo(() => portfolio.data?.holdings?.find((h) => h.ticker === debouncedTicker)?.quantity ?? 0, [portfolio.data, debouncedTicker]);

  // Editing the order means a new trade: forget any pending request ID.
  const edit = (setter) => (value) => {
    setter(value);
    setPendingRequestId(null);
    setOutcome(null);
  };

  async function submit(e) {
    e?.preventDefault();
    const requestId = pendingRequestId ?? newRequestId();
    setPendingRequestId(requestId);
    setBusy(true);
    setOutcome(null);
    try {
      const result = await api('trading-service', '/trades', {
        method: 'POST',
        auth: true,
        body: { side, ticker: ticker.trim().toUpperCase(), quantity: qty, requestId },
      });
      setOutcome({ kind: 'done', result });
      setPendingRequestId(null);
      portfolio.reload({ quiet: true });
    } catch (err) {
      const uncertain = err.code === 'TRADE_OUTCOME_UNKNOWN' || (err.service === 'trading-service' && err.unavailable);
      if (uncertain) {
        setOutcome({ kind: 'unknown', error: err, requestId });
      } else {
        setOutcome({ kind: 'rejected', error: err });
        setPendingRequestId(null);
      }
    } finally {
      setBusy(false);
    }
  }

  const noPortfolio = portfolio.error?.code === 'NO_PORTFOLIO';

  return (
    <>
      {noPortfolio && (
        <Notice tone="info" title="Set a starting balance first" action={<Link className="btn btn-primary" to="/portfolio">Set balance</Link>}>
          You need a portfolio with virtual cash before you can trade.
        </Notice>
      )}
      <form className="card form" onSubmit={submit}>
        <div className="segmented" role="radiogroup" aria-label="Order side">
          {['buy', 'sell'].map((s) => (
            <button key={s} type="button" role="radio" aria-checked={side === s} className={side === s ? `active ${s}` : ''} onClick={() => edit(setSide)(s)}>
              {s === 'buy' ? 'Buy' : 'Sell'}
            </button>
          ))}
        </div>
        <div className="form-row">
          <label>
            Ticker
            <input required value={ticker} onChange={(e) => edit(setTicker)(e.target.value.toUpperCase())} placeholder="AAPL" maxLength={15} />
          </label>
          <label>
            Shares
            <input required type="number" min="1" max="1000000" step="1" inputMode="numeric" value={quantity} onChange={(e) => edit(setQuantity)(e.target.value)} />
          </label>
        </div>

        <div className="order-summary">
          <div>
            <span className="muted">Price</span>
            <strong>
              {quote.loading && validTicker ? '…' : quote.data ? money(quote.data.price) : '—'} <StaleBadge quote={quote.data} />
            </strong>
          </div>
          <div>
            <span className="muted">{side === 'buy' ? 'Estimated cost' : 'Estimated proceeds'}</span>
            <strong>{money(estimate)}</strong>
          </div>
          <div>
            <span className="muted">{side === 'buy' ? 'Cash available' : `${debouncedTicker || 'Shares'} owned`}</span>
            <strong>{portfolio.data ? (side === 'buy' ? money(portfolio.data.cash) : owned) : portfolio.error?.unavailable ? 'unavailable' : '—'}</strong>
          </div>
        </div>
        {quote.error && validTicker && <ServiceProblem error={quote.error} />}
        <p className="hint">The final price is fetched when you place the order; estimates can differ slightly.</p>

        <button type="submit" className={`btn ${side === 'buy' ? 'btn-buy' : 'btn-sell'}`} disabled={busy || !qtyValid || !ticker.trim() || noPortfolio}>
          {busy ? 'Placing order…' : `${side === 'buy' ? 'Buy' : 'Sell'} ${qtyValid ? qty : ''} ${ticker.trim().toUpperCase()}`}
        </button>
      </form>

      {outcome?.kind === 'done' && <TradeDone result={outcome.result} />}
      {outcome?.kind === 'rejected' && <ServiceProblem error={outcome.error} title={outcome.error.status === 409 ? 'Trade rejected: nothing changed' : 'Trade not placed'} />}
      {outcome?.kind === 'unknown' && (
        <Notice
          tone="warn"
          title="We could not confirm this trade"
          action={
            <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
              Retry safely
            </button>
          }
        >
          {outcome.error.message} Retrying sends the same request ID ({outcome.requestId.slice(0, 8)}…), so the trade can never happen twice.
        </Notice>
      )}
    </>
  );
}

function TradeDone({ result }) {
  const t = result.trade;
  const verb = t.side === 'buy' ? 'Bought' : 'Sold';
  return (
    <Notice tone="success" title={result.replayed ? 'This trade had already gone through' : `${verb} ${t.quantity} ${t.ticker}`}>
      {result.replayed && 'Your retry was recognised by its request ID, so it was not executed a second time. '}
      {verb} {t.quantity} {t.ticker} at {money(t.price)} for {money(t.total)}
      {t.realizedPL !== null && t.realizedPL !== undefined ? ` (realized ${t.realizedPL >= 0 ? 'gain' : 'loss'} ${money(Math.abs(t.realizedPL))})` : ''}. Cash is now {money(result.cash)}; you hold {result.holding.quantity} {t.ticker}.
      {result.quote?.stale ? ' The price used was possibly out of date because live data was unavailable.' : ''}{' '}
      <Link to="/portfolio">View portfolio →</Link>
    </Notice>
  );
}
