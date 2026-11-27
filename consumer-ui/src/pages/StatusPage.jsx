import { useCallback, useEffect, useState } from 'react';
import { fetchJson } from '@mocktrade/shared-lib/http';
import { config, SERVICES } from '../config.js';
import { registry } from '../registry.js';
import { useInterval } from '../hooks.js';
import { Loading } from '../components/ui.jsx';

/**
 * Operator view used in the demo: both registries' live lists side by side, this browser's failover
 * state (which registry it asks first), and the health of every service.
 */
async function registryStatus(url, role) {
  try {
    const [health, list] = await Promise.all([fetchJson(`${url}/health`, { timeoutMs: 2000 }), fetchJson(`${url}/services`, { timeoutMs: 2000 })]);
    return { role, url, up: health.ok, health: health.data, services: list.data?.services ?? [] };
  } catch (err) {
    return { role, url, up: false, error: err.code === 'TIMEOUT' ? 'no answer within 2 s' : 'not reachable', services: [] };
  }
}

async function serviceStatus(name) {
  try {
    const url = await registry.lookup(name, { fresh: true });
    const res = await fetchJson(`${url}/health`, { timeoutMs: 3000 });
    return { name, url, up: res.ok, health: res.data };
  } catch (err) {
    return { name, up: false, error: err.code === 'SERVICE_UNAVAILABLE' ? 'not registered' : 'not responding' };
  }
}

function details(health) {
  if (!health) return '';
  const parts = [];
  if (health.database) parts.push(`database ${health.database}`);
  if (health.quota) parts.push(`Alpha Vantage: ${health.quota.requestsToday}/${health.quota.dailyLimit} today${health.quota.blockReason ? ` (${health.quota.blockReason})` : ''}`);
  if (health.provider?.startsWith('none')) parts.push('seeded prices only');
  if (health.dependsOn) parts.push(`depends on ${health.dependsOn.join(', ')}`);
  return parts.join(' · ');
}

export default function StatusPage() {
  const [snapshot, setSnapshot] = useState(null);
  const [auto, setAuto] = useState(true);

  const refresh = useCallback(async () => {
    const regs = await Promise.all(config.registries.map((url, i) => registryStatus(url, i === 0 ? 'primary' : 'backup')));
    const services = await Promise.all(Object.keys(SERVICES).map(serviceStatus));
    setSnapshot({ regs, services, client: registry.status(), at: new Date() });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useInterval(() => {
    if (auto) refresh();
  }, 3000);

  if (!snapshot) return <Loading label="Checking every component…" />;
  const skipped = snapshot.client.registries.find((r) => r.role === 'primary')?.skippedUntil;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <div className="eyebrow">Operations</div>
          <h1>System status</h1>
          <p className="subtitle">Live view of both service registries and every service. Checked {snapshot.at.toLocaleTimeString()}.</p>
        </div>
        <div className="page-actions">
          <label className="toggle">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Refresh every 3 s
          </label>
          <button type="button" className="btn btn-secondary" onClick={refresh}>
            Refresh now
          </button>
        </div>
      </header>

      <div className="two-col">
        {snapshot.regs.map((reg) => (
          <section key={reg.role} className={`card registry-card ${reg.up ? '' : 'down'}`}>
            <div className="card-head">
              <h2 className="card-title">
                {reg.role === 'primary' ? 'Primary' : 'Backup'} registry
              </h2>
              <span className={`pill ${reg.up ? 'pill-ok' : 'pill-bad'}`}>{reg.up ? 'Up' : 'Down'}</span>
            </div>
            <code className="url">{reg.url}</code>
            {reg.up ? (
              <p className="muted small">
                Up {Math.round(reg.health.uptimeMs / 1000)} s · {reg.services.length} live service{reg.services.length === 1 ? '' : 's'}
                {reg.health.warmingUp ? ' · warming up (list may still be refilling)' : ''}
              </p>
            ) : (
              <p className="muted small">{reg.error}</p>
            )}
            <ul className="mini-list">
              {reg.services.map((s) => (
                <li key={s.name}>
                  <span className="dot dot-ok" /> <code>{s.name}</code> <span className="muted">heartbeat {s.secondsSinceHeartbeat} s ago</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <section className="card">
        <h2 className="card-title">This browser's lookups</h2>
        <p>
          {skipped ? (
            <>
              The primary did not answer, so lookups go to the <strong>backup first</strong> until {new Date(skipped).toLocaleTimeString()}.
            </>
          ) : (
            <>
              Lookups go to the <strong>primary first</strong>, then the backup if the primary times out (2 s), fails or answers “not found”.
            </>
          )}{' '}
          {snapshot.client.lastAnsweredBy && (
            <>
              Last answer came from the <strong>{snapshot.client.lastAnsweredBy}</strong> registry.
            </>
          )}
        </p>
      </section>

      <section className="card">
        <h2 className="card-title">Services</h2>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Status</th>
                <th>URL</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.services.map((s) => (
                <tr key={s.name}>
                  <td>
                    <span className="service-id">{SERVICES[s.name].id}</span> {SERVICES[s.name].label}
                  </td>
                  <td>
                    <span className={`pill ${s.up ? 'pill-ok' : 'pill-bad'}`}>{s.up ? 'Running' : s.error}</span>
                  </td>
                  <td>
                    <code className="url">{s.url ?? '—'}</code>
                  </td>
                  <td className="muted small">{details(s.health)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
