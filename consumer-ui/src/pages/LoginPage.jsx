import { useState } from 'react';
import { api } from '../api.js';
import { navigate, useRoute } from '../router.jsx';
import { setSession, takeNotice, useSession } from '../session.js';
import { dateTime } from '../format.js';
import { Notice, PageHeader, ServiceProblem } from '../components/ui.jsx';

/** S1 page: create an account (S1-FR1) or log in (S1-FR2); wrong credentials are rejected (S1-FR3). */
export default function LoginPage() {
  const { params } = useRoute();
  const session = useSession();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ username: '', password: '', displayName: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice] = useState(() => takeNotice());

  const update = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = mode === 'login' ? { username: form.username, password: form.password } : form;
      const result = await api('account-service', mode === 'login' ? '/auth/login' : '/auth/register', { method: 'POST', body });
      setSession(result);
      navigate(params.next || (mode === 'register' ? '/portfolio' : '/'));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (session) {
    return (
      <div className="page narrow">
        <PageHeader service="account-service" title={`Hello, ${session.user.displayName}`} subtitle={`You are logged in as ${session.user.username}.`} />
        <div className="card">
          <p>Your session token expires {dateTime(session.expiresAt)}. Every service checks it on its own, so you stay logged in even if the account service goes down.</p>
          <div className="button-row">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/portfolio')}>
              Go to my portfolio
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => navigate('/stocks')}>
              Browse stocks
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page narrow">
      <PageHeader service="account-service" title={mode === 'login' ? 'Log in' : 'Create your account'} subtitle="Accounts keep each trader's simulated portfolio separate. No real money is involved." />
      {notice && <Notice tone="info">{notice}</Notice>}
      <div className="card">
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(null); }}>
            Log in
          </button>
          <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError(null); }}>
            Create account
          </button>
        </div>
        <form className="form" onSubmit={submit}>
          <label>
            Username
            <input autoComplete="username" required minLength={3} maxLength={30} value={form.username} onChange={update('username')} />
          </label>
          {mode === 'register' && (
            <label>
              Name <span className="muted">(optional)</span>
              <input autoComplete="name" maxLength={60} value={form.displayName} onChange={update('displayName')} />
            </label>
          )}
          <label>
            Password
            <input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'register' ? 8 : 1} value={form.password} onChange={update('password')} />
            {mode === 'register' && <span className="hint">At least 8 characters. It is stored only as a salted hash.</span>}
          </label>
          <ServiceProblem error={error} />
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  );
}
