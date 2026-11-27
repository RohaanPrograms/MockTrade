import { SERVICES, serviceLabel } from '../config.js';
import { Link } from '../router.jsx';
import { useSession } from '../session.js';

export function PageHeader({ service, title, subtitle, children }) {
  const meta = service ? SERVICES[service] : null;
  return (
    <header className="page-header">
      <div>
        {meta && (
          <div className="eyebrow">
            <span className="service-id">{meta.id}</span> {meta.label}
          </div>
        )}
        <h1>{title}</h1>
        {subtitle && <p className="subtitle">{subtitle}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function Notice({ tone = 'info', title, children, action }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <div className="notice-body">
        {title && <strong className="notice-title">{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action && <div className="notice-action">{action}</div>}
    </div>
  );
}

/** What still works when each service is down (PR2 Section 7.2), shown next to the outage message. */
const STILL_WORKS = {
  'account-service': 'If you are already logged in, everything else keeps working.',
  'stock-service': 'Login and your holdings still work. Prices, trading, portfolio value and analytics need stock data.',
  'trading-service': 'Login, stock search, your portfolio and analytics still work.',
  'portfolio-service': 'Login and stock search still work. No trade can change anything while it is down.',
  'analytics-service': 'Logging in, searching stocks, trading and viewing your holdings all still work.',
};

/** Shows an ApiError: an outage panel when the service is unreachable, otherwise the error message. */
export function ServiceProblem({ error, onRetry, title }) {
  if (!error) return null;
  const retry = onRetry && (
    <button type="button" className="btn btn-secondary" onClick={() => onRetry()}>
      Try again
    </button>
  );
  if (error.unavailable) {
    return (
      <Notice tone="warn" title={title ?? `${serviceLabel(error.service)} is temporarily unavailable`} action={retry}>
        {error.message} {STILL_WORKS[error.service] ?? ''}
      </Notice>
    );
  }
  // The service answered, but something it depends on is down (e.g. 503 STOCK_DATA_UNAVAILABLE): degraded, not a user error.
  if (error.status === 503 || error.status === 504) {
    return (
      <Notice tone="warn" title={title} action={retry}>
        {error.message}
      </Notice>
    );
  }
  return (
    <Notice tone="error" title={title} action={retry}>
      {error.message}
    </Notice>
  );
}

export function Loading({ label = 'Loading…' }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" /> {label}
    </div>
  );
}

export function StaleBadge({ quote }) {
  if (!quote?.stale) return null;
  const explanation =
    quote.source === 'seed'
      ? quote.seedPriceSource === 'alpha-vantage'
        ? `Saved Alpha Vantage price${quote.asOf ? ` from ${quote.asOf}` : ''}: live data is unavailable right now.`
        : 'Offline reference price: live data is unavailable right now.'
      : `Last known price${quote.asOf ? ` from ${new Date(quote.asOf).toLocaleString()}` : ''}: live data is unavailable right now.`;
  return (
    <span className="badge badge-warn" title={explanation}>
      Possibly out of date
    </span>
  );
}

export function Stat({ label, value, detail, tone }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone ? `tone-${tone}` : ''}`}>{value}</div>
      {detail && <div className={`stat-detail ${tone ? `tone-${tone}` : ''}`}>{detail}</div>}
    </div>
  );
}

export function RequireLogin({ next, children }) {
  const session = useSession();
  if (session) return children;
  return (
    <Notice
      tone="info"
      title="Log in to continue"
      action={
        <Link className="btn btn-primary" to={`/login?next=${encodeURIComponent(next)}`}>
          Log in
        </Link>
      }
    >
      This page shows your own simulated portfolio, so it needs your account.
    </Notice>
  );
}
