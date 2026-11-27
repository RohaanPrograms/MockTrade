import NavBar from './components/NavBar.jsx';
import WakeBanner from './components/WakeBanner.jsx';
import { Link, useRoute } from './router.jsx';
import DiscoverPage from './pages/DiscoverPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import StocksPage from './pages/StocksPage.jsx';
import TradePage from './pages/TradePage.jsx';
import PortfolioPage from './pages/PortfolioPage.jsx';
import AnalyticsPage from './pages/AnalyticsPage.jsx';
import StatusPage from './pages/StatusPage.jsx';
import ServicePage from './pages/ServicePage.jsx';

function pageFor(path) {
  if (path === '/') return <DiscoverPage />;
  if (path === '/login') return <LoginPage />;
  if (path === '/stocks') return <StocksPage />;
  if (path.startsWith('/stocks/')) return <StocksPage ticker={decodeURIComponent(path.slice('/stocks/'.length))} />;
  if (path === '/trade') return <TradePage />;
  if (path === '/portfolio') return <PortfolioPage />;
  if (path === '/analytics') return <AnalyticsPage />;
  if (path === '/status') return <StatusPage />;
  if (path.startsWith('/service/')) return <ServicePage name={decodeURIComponent(path.slice('/service/'.length))} />;
  return (
    <div className="page narrow">
      <h1>Page not found</h1>
      <p>
        <Link to="/">Back to service discovery</Link>
      </p>
    </div>
  );
}

export default function App() {
  const { path } = useRoute();
  return (
    <>
      <NavBar />
      <WakeBanner />
      <main className="main" key={path}>
        {pageFor(path)}
      </main>
      <footer className="footer">MockTrade · CS4471A/CS9549A Group 17 · simulated trading with virtual money only</footer>
    </>
  );
}
