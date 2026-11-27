import { useState } from 'react';
import { fetchJson } from '@mocktrade/shared-lib/http';
import { registry } from '../registry.js';
import { useResource } from '../hooks.js';
import { Link } from '../router.jsx';
import { Loading, Notice } from '../components/ui.jsx';

/**
 * Generic page for a registered service this consumer has no dedicated page for: a service added at
 * run time is still discoverable and reachable without changing the consumer (PR2 Section 4.4).
 */
export default function ServicePage({ name }) {
  const entry = useResource(async () => {
    const found = await registry.search(name);
    return found.services.find((s) => s.name === name) ?? null;
  }, [name]);
  const [health, setHealth] = useState(null);

  async function check() {
    setHealth({ status: 'checking' });
    try {
      const res = await fetchJson(`${entry.data.url}/health`, { timeoutMs: 3000 });
      setHealth({ status: res.ok ? 'up' : 'error', body: res.data });
    } catch (err) {
      setHealth({ status: 'down', error: err.message });
    }
  }

  return (
    <div className="page narrow">
      <header className="page-header">
        <div>
          <div className="eyebrow">Registered service</div>
          <h1>{name}</h1>
        </div>
        <div className="page-actions">
          <Link to="/" className="btn btn-secondary">
            ← Discover
          </Link>
        </div>
      </header>
      {entry.loading && <Loading />}
      {entry.error && <Notice tone="error">No service registry is answering right now.</Notice>}
      {entry.status === 'ready' && !entry.data && <Notice tone="warn">{name} is not registered right now. It may have been stopped.</Notice>}
      {entry.data && (
        <div className="card">
          <p>{entry.data.description || 'No description.'}</p>
          <dl className="facts">
            <div className="fact">
              <dt>URL</dt>
              <dd>
                <code>{entry.data.url}</code>
              </dd>
            </div>
            <div className="fact">
              <dt>Registered</dt>
              <dd>{new Date(entry.data.registeredAt).toLocaleString()}</dd>
            </div>
            <div className="fact">
              <dt>Last heartbeat</dt>
              <dd>{entry.data.secondsSinceHeartbeat} s ago</dd>
            </div>
          </dl>
          <button type="button" className="btn btn-primary" onClick={check}>
            Check health
          </button>
          {health && <pre className="code-block">{health.status === 'checking' ? 'Checking…' : JSON.stringify(health.body ?? { error: health.error }, null, 2)}</pre>}
        </div>
      )}
    </div>
  );
}
