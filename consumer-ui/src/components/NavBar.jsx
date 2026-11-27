import { api } from '../api.js';
import { Link, navigate, useRoute } from '../router.jsx';
import { clearSession, useSession } from '../session.js';

const LINKS = [
  { to: '/', label: 'Discover', match: (p) => p === '/' || p.startsWith('/service/') },
  { to: '/stocks', label: 'Stocks', match: (p) => p.startsWith('/stocks') },
  { to: '/trade', label: 'Trade', match: (p) => p.startsWith('/trade') },
  { to: '/portfolio', label: 'Portfolio', match: (p) => p.startsWith('/portfolio') },
  { to: '/analytics', label: 'Analytics', match: (p) => p.startsWith('/analytics') },
  { to: '/status', label: 'System status', match: (p) => p.startsWith('/status') },
];

export default function NavBar() {
  const { path } = useRoute();
  const session = useSession();

  async function logout() {
    // Tell S1 (S1-FR4), but log out locally even if S1 is unavailable: the token is simply discarded.
    await api('account-service', '/auth/logout', { method: 'POST', auth: true }).catch(() => {});
    clearSession();
    navigate('/login');
  }

  return (
    <nav className="navbar" aria-label="Main">
      <div className="navbar-inner">
        <Link to="/" className="brand" aria-label="MockTrade home">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#1e232b" />
            <path d="M6 22l6-7 5 4 9-11" fill="none" stroke="#84cc16" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>MockTrade</span>
        </Link>
        <div className="nav-links">
          {LINKS.map((link) => (
            <Link key={link.to} to={link.to} className={link.match(path) ? 'active' : undefined}>
              {link.label}
            </Link>
          ))}
        </div>
        <div className="nav-session">
          {session ? (
            <>
              <span className="nav-user" title={`Signed in as ${session.user.username}`}>
                {session.user.displayName}
              </span>
              <button type="button" className="btn btn-ghost" onClick={logout}>
                Log out
              </button>
            </>
          ) : (
            <Link to="/login" className="btn btn-primary btn-small">
              Log in
            </Link>
          )}
        </div>
      </div>
    </nav>
  );
}
