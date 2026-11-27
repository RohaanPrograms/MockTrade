import { useCallback, useEffect, useRef, useState } from 'react';
import { SERVICES } from '../config.js';
import { registry, subscribeToRegistryEvents } from '../registry.js';
import { navigate } from '../router.jsx';
import { timeAgo } from '../format.js';
import { useInterval } from '../hooks.js';
import { useWakeState } from '../wake.js';
import { Loading, Notice } from '../components/ui.jsx';

/**
 * Service discovery (CON-FR1 to FR3): a search box, a list of clickable results from the registry,
 * and a click takes the user to that service's page. The list refreshes by itself when the registry
 * publishes a change (pub/sub), so a stopped service disappears without searching again.
 */
const EVENT_TEXT = {
  'service-registered': 'registered',
  'service-deregistered': 'deregistered (planned shutdown)',
  'service-expired': 'removed: no heartbeat for 30 s',
};

function AnsweredBy({ answered }) {
  if (answered[0] === 'backup') return <span className="pill pill-warn">Answered by the backup registry (primary unavailable)</span>;
  if (answered.length > 1) return <span className="pill pill-warn">Primary registry just restarted: its list was merged with the backup's</span>;
  return <span className="pill pill-ok">Answered by the primary registry</span>;
}

const pageFor = (service) => (service.page && Object.values(SERVICES).some((s) => s.page === service.page) ? service.page : `/service/${service.name}`);

export default function DiscoverPage() {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState({ status: 'loading', services: [], answeredBy: [], error: null });
  const [connections, setConnections] = useState({ primary: false, backup: false });
  const [events, setEvents] = useState([]);
  const queryRef = useRef(query);
  queryRef.current = query;
  const connectionsRef = useRef(connections);

  const load = useCallback(async (q, { quiet = false } = {}) => {
    if (!quiet) setResult((r) => ({ ...r, status: 'loading' }));
    try {
      const found = await registry.search(q);
      setResult({ status: 'ready', ...found, error: null, at: Date.now() });
    } catch {
      setResult({ status: 'error', services: [], answeredBy: [], error: 'Neither the primary nor the backup registry is answering, so services cannot be discovered right now.' });
    }
  }, []);

  useEffect(() => {
    load(query);
  }, [query, load]);

  // Pub/sub: any registry change triggers a quiet refresh (debounced, since both registries announce it).
  // A registry's event stream dropping or coming back also triggers one, so "answered by" stays truthful.
  useEffect(() => {
    let timer;
    const refreshSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => load(queryRef.current, { quiet: true }), 300);
    };
    const unsubscribe = subscribeToRegistryEvents({
      onEvent: (event) => {
        setEvents((list) => (list.some((e) => e.name === event.name && e.type === event.type && event.at - e.at < 3000) ? list : [event, ...list].slice(0, 5)));
        refreshSoon();
      },
      onConnection: (role, ok) => {
        if (connectionsRef.current[role] === ok) return;
        connectionsRef.current = { ...connectionsRef.current, [role]: ok };
        setConnections(connectionsRef.current);
        refreshSoon();
      },
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [load]);

  // Keeps "heartbeat x s ago" current and catches anything the event stream missed.
  useInterval(() => load(queryRef.current, { quiet: true }), 10_000);

  const { active } = useWakeState();
  const answered = result.answeredBy ?? [];
  const live = connections.primary || connections.backup;

  return (
    <div className="page">
      <section className="hero">
        <h1>Find a MockTrade service</h1>
        <p>Every service registers itself with the service registry while it runs. Search the live list, then open a service.</p>
        <form
          className="search-bar"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(input.trim());
          }}
        >
          <input
            type="search"
            aria-label="Search services"
            placeholder="Search services, e.g. stock, trading, portfolio"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            Search
          </button>
        </form>
        <div className="discovery-meta">
          {result.status === 'ready' && answered.length > 0 && <AnsweredBy answered={answered} />}
          {result.status === 'ready' && result.warmingUp && <span className="pill pill-warn">Registries just started; the list may still be refilling</span>}
          <span className={`pill ${live ? 'pill-ok' : 'pill-muted'}`} title="The registry publishes service-added and service-removed events; this page subscribes to them.">
            Live updates {live ? 'on' : active ? 'reconnecting' : 'paused while you are away'}
          </span>
        </div>
      </section>

      {events.length > 0 && (
        <div className="event-feed" aria-live="polite">
          {events.map((event) => (
            <div key={`${event.name}-${event.type}-${event.at.getTime()}`} className="event-item">
              <span className={`dot ${event.type === 'service-registered' ? 'dot-ok' : 'dot-bad'}`} />
              <code>{event.name}</code> {EVENT_TEXT[event.type]} <span className="muted">· {timeAgo(event.at)}</span>
            </div>
          ))}
        </div>
      )}

      {result.status === 'loading' && result.services.length === 0 && <Loading label="Asking the registry…" />}
      {result.status === 'error' && <Notice tone="error" title="Service registry unavailable">{result.error}</Notice>}

      {result.status !== 'error' && !(result.status === 'loading' && result.services.length === 0) && (
        <>
          <div className="results-heading">
            {query ? (
              <span>
                {result.services.length} service{result.services.length === 1 ? '' : 's'} matching “{query}”
              </span>
            ) : (
              <span>
                {result.services.length} running service{result.services.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {result.status === 'ready' && result.services.length === 0 && (
            <Notice tone="info">{query ? `No running service matches “${query}”.` : 'No services are registered right now.'}</Notice>
          )}
          <ul className="service-grid">
            {result.services.map((service) => {
              const meta = SERVICES[service.name];
              return (
                <li key={service.name}>
                  <button type="button" className="service-card" onClick={() => navigate(pageFor(service))}>
                    <div className="service-card-top">
                      <span className="service-id">{meta?.id ?? 'SVC'}</span>
                      <span className="heartbeat" title={`Last heartbeat ${service.lastHeartbeat}`}>
                        <span className="dot dot-ok" /> heartbeat {service.secondsSinceHeartbeat ?? 0} s ago
                      </span>
                    </div>
                    <h2>{meta?.label ?? service.name}</h2>
                    <p>{service.description}</p>
                    <div className="service-card-foot">
                      <code>{service.name}</code>
                      <code className="url">{service.url}</code>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
