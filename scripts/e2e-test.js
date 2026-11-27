#!/usr/bin/env node
/**
 * End-to-end system test. Starts a SEPARATE copy of MockTrade on other ports (+1500: registries on
 * 5500/5501, services on 5601-5605, web app on 9580) with short timings (heartbeat 1 s, expiry 4 s),
 * so it never disturbs `npm run dev` and finishes in about a minute. It uses seeded prices only, so
 * it spends no Alpha Vantage requests. Needs the databases from .env (run `npm run db:start`).
 *
 *   npm run test:e2e
 *   npm run test:e2e -- --report docs/E2E-TEST-RESULTS.md
 */
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createStack, ROOT } from './lib/stack.js';
import { callService, createRegistryClient, ServiceUnavailableError } from '../shared-lib/registry-client.js';
import { fetchJson } from '../shared-lib/http.js';

const TIMING = {
  HEARTBEAT_INTERVAL_MS: '1000',
  EXPIRY_MS: '4000',
  WARMUP_MS: '1500',
  URL_CACHE_TTL_MS: '0',
  PRIMARY_DOWN_MS: '3000',
  LOOKUP_TIMEOUT_MS: '1000',
};
const SERVICES = ['account-service', 'stock-service', 'trading-service', 'portfolio-service', 'analytics-service'];

const logTail = [];
const stack = createStack({
  portOffset: 1500,
  envOverrides: { ...TIMING, ALPHA_VANTAGE_API_KEY: '', LOG_LEVEL: 'warn' },
  color: false,
  print: (line) => {
    logTail.push(line);
    if (logTail.length > 60) logTail.shift();
  },
});
const urls = { primary: stack.find('primary').url, backup: stack.find('backup').url };

if (/@localhost:5433\//.test(stack.env.DATABASE_URL_S4 || '') && process.platform !== 'win32') {
  spawnSync('sh', [join(ROOT, 'scripts', 'local-postgres.sh'), 'start'], { stdio: 'ignore' });
}

// ----- helpers ------------------------------------------------------------------------------------

const results = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function check(name, requirements, fn) {
  const started = Date.now();
  try {
    const note = (await fn()) ?? '';
    results.push({ name, requirements, ok: true, note });
    console.log(`  ✔ ${name}  [${requirements}]${note ? `  ${note}` : ''}`);
  } catch (err) {
    results.push({ name, requirements, ok: false, note: err.message });
    console.log(`  ✘ ${name}  [${requirements}]  ${err.message}  (${Date.now() - started} ms)`);
  }
}

async function eventually(fn, timeoutMs, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch (err) {
      last = err;
    }
    await wait(intervalMs);
  }
  throw new Error(last?.message ?? `condition not met within ${timeoutMs} ms`);
}

const newClient = () => createRegistryClient({ primaryUrl: urls.primary, backupUrl: urls.backup, lookupTimeoutMs: 1000, urlCacheTtlMs: 0, primaryDownMs: 3000, logger: { info() {}, warn() {} } });
let client = newClient();

async function call(service, path, { method = 'GET', body, token } = {}) {
  return callService(client, service, path, { method, body, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeoutMs: 5000 });
}

const registryList = async (role) => (await fetchJson(`${urls[role]}/services`, { timeoutMs: 1000 })).data?.services ?? [];
const listed = async (role, name) => (await registryList(role)).some((s) => s.name === name);
const timed = async (fn) => {
  const started = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - started) };
};

async function startAndRegister(id, name) {
  stack.start(id);
  await stack.waitForHealth(id, 15_000);
  await eventually(async () => (await listed('primary', name)) && (await listed('backup', name)), 8000);
}

async function placeTrade(token, order) {
  return call('trading-service', '/trades', { method: 'POST', token, body: { requestId: randomUUID(), ...order } });
}

// ----- run ----------------------------------------------------------------------------------------

console.log('Starting a test copy of MockTrade (registries :5500/:5501, services :5601-5605, web app :9580)…');
try {
  for (const id of ['registry-primary', 'registry-backup']) stack.start(id);
  await Promise.all(['registry-primary', 'registry-backup'].map((id) => stack.waitForHealth(id)));
  for (const id of ['s1-account', 's2-stock', 's3-trading', 's4-portfolio', 's5-analytics', 'consumer-ui']) stack.start(id);
  await Promise.all(['s1', 's2', 's3', 's4', 's5', 'ui'].map((id) => stack.waitForHealth(id)));
} catch (err) {
  console.error(`Could not start the test stack: ${err.message}\n${logTail.join('\n')}`);
  await stack.stopAll('SIGKILL');
  process.exit(1);
}

console.log('\nDiscovery and registry');
await check('All five services register with both registries at start-up', 'ASR2, REG-FR1, REG-QR3', async () => {
  await eventually(async () => {
    const [p, b] = await Promise.all([registryList('primary'), registryList('backup')]);
    return SERVICES.every((n) => p.some((s) => s.name === n) && b.some((s) => s.name === n));
  }, 10_000);
  return '5/5 listed in primary and backup';
});

await check('Search returns name, description and URL of matching services', 'REG-FR4, CON-FR1', async () => {
  const res = await fetchJson(`${urls.primary}/services?q=stock`);
  const [hit] = res.data.services;
  expect(res.data.services.length === 1 && hit.name === 'stock-service', `unexpected results ${JSON.stringify(res.data.services.map((s) => s.name))}`);
  expect(hit.description && hit.url && hit.page === '/stocks', 'missing description, URL or page');
  return `stock-service -> ${hit.url}`;
});

await check('Registry writes are refused without the service key', 'REG-QR2', async () => {
  const entry = { name: 'fake-service', description: 'x', url: 'http://evil.example' };
  const none = await fetchJson(`${urls.primary}/services`, { method: 'POST', body: entry });
  const wrong = await fetchJson(`${urls.primary}/services`, { method: 'POST', body: entry, headers: { 'X-Service-Key': 'guess' } });
  expect(none.status === 401 && wrong.status === 401, `got ${none.status}/${wrong.status}`);
  expect(!(await listed('primary', 'fake-service')), 'fake service was listed');
  return '401 without key and with a wrong key';
});

console.log('\nAccounts (S1)');
const username = `e2e_${Date.now().toString(36)}`;
let token;
await check('Register creates an account and returns a token', 'S1-FR1, S1-FR6', async () => {
  const res = await call('account-service', '/auth/register', { method: 'POST', body: { username, password: 'correct-horse-1' } });
  expect(res.status === 201 && res.data.token, `HTTP ${res.status}`);
  token = res.data.token;
  return `user ${username}`;
});
await check('Wrong password is rejected; right password logs in', 'S1-FR2, S1-FR3', async () => {
  const bad = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'wrong-password' } });
  const good = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } });
  expect(bad.status === 401 && bad.data.error.code === 'INVALID_CREDENTIALS', `bad login gave ${bad.status}`);
  expect(good.status === 200 && good.data.token, `good login gave ${good.status}`);
  token = good.data.token;
});

console.log('\nStock information (S2)');
let applePrice;
await check('Search by ticker finds the stock', 'S2-FR1', async () => {
  const res = await call('stock-service', '/stocks/search?ticker=AAP');
  expect(res.data.results.some((r) => r.symbol === 'AAPL'), 'AAPL not found');
});
await check('Stock details include company information and a price', 'S2-FR2, S2-FR3', async () => {
  const res = await call('stock-service', '/stocks/AAPL');
  expect(res.data.name === 'Apple Inc.' && typeof res.data.quote.price === 'number', 'missing name or price');
  applePrice = res.data.quote.price;
  return `AAPL ${applePrice}`;
});
await check('Without live data, the seeded price is served and marked stale', 'S2-FR5, ASR8', async () => {
  const res = await call('stock-service', '/stocks/IBM/quote');
  expect(res.data.stale === true && res.data.source === 'seed', `stale=${res.data.stale} source=${res.data.source}`);
});
await check('An invalid symbol gets a clear error', 'S2-FR4', async () => {
  const res = await call('stock-service', '/stocks/%24%24%24');
  expect(res.status === 400 && res.data.error.code === 'INVALID_TICKER', `HTTP ${res.status}`);
});

console.log('\nTrading and portfolio (S3, S4)');
const portfolioOf = async (t = token) => (await call('portfolio-service', '/portfolios/me', { token: t })).data;
await check('Trading needs a valid token', 'S3-QR3, ASR5', async () => {
  const res = await placeTrade(null, { side: 'buy', ticker: 'AAPL', quantity: 1 });
  expect(res.status === 401, `HTTP ${res.status}`);
});
await check('Set a starting balance', 'S4-FR6, S4-FR1', async () => {
  const res = await call('portfolio-service', '/portfolios', { method: 'POST', token, body: { startingBalance: 10_000 } });
  expect(res.status === 201 && res.data.cash === 10_000, `HTTP ${res.status}`);
});
const firstOrder = { requestId: randomUUID(), side: 'buy', ticker: 'AAPL', quantity: 10 };
await check('Buy shares: cash goes down, holdings go up', 'S3-FR1, S3-FR4, S3-FR6, S4-FR5', async () => {
  const res = await call('trading-service', '/trades', { method: 'POST', token, body: firstOrder });
  expect(res.status === 201, `HTTP ${res.status} ${JSON.stringify(res.data)}`);
  expect(Math.abs(res.data.cash - (10_000 - 10 * applePrice)) < 0.01, `cash ${res.data.cash}`);
  return `bought 10 AAPL @ ${res.data.trade.price}, cash ${res.data.cash}`;
});
await check('Retrying the same request ID does not trade twice', 'S3-QR5', async () => {
  const res = await call('trading-service', '/trades', { method: 'POST', token, body: firstOrder });
  const p = await portfolioOf();
  expect(res.status === 200 && res.data.replayed === true, `HTTP ${res.status} replayed=${res.data.replayed}`);
  expect(p.holdings[0].quantity === 10, `holding ${p.holdings[0].quantity}`);
});
await check('Buying more than the cash allows is rejected and changes nothing', 'S3-FR3, S3-QR1, S3-QR2', async () => {
  const before = await portfolioOf();
  const res = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1_000_000 });
  const after = await portfolioOf();
  expect(res.status === 409 && res.data.error.code === 'INSUFFICIENT_FUNDS', `HTTP ${res.status}`);
  expect(JSON.stringify(after.holdings) === JSON.stringify(before.holdings) && after.cash === before.cash, 'portfolio changed');
});
await check('Selling more shares than owned is rejected', 'S3-FR5, S3-QR2', async () => {
  const res = await placeTrade(token, { side: 'sell', ticker: 'AAPL', quantity: 11 });
  expect(res.status === 409 && res.data.error.code === 'INSUFFICIENT_SHARES', `HTTP ${res.status}`);
});
await check('Sell part of a holding', 'S3-FR2', async () => {
  const res = await placeTrade(token, { side: 'sell', ticker: 'AAPL', quantity: 4 });
  expect(res.status === 201 && res.data.holding.quantity === 6, `HTTP ${res.status}`);
});
await check('Portfolio value = cash + holdings at current prices', 'S4-FR2, S4-FR3, S4-FR4', async () => {
  const value = (await call('portfolio-service', '/portfolios/me/value', { token })).data;
  expect(Math.abs(value.totalValue - (value.cash + 6 * applePrice)) < 0.01, `total ${value.totalValue}`);
  return `total ${value.totalValue}`;
});
await check('Analytics: total P/L = realized + unrealized; return % from starting balance', 'S5-FR1, S5-FR2, S5-QR2', async () => {
  const a = (await call('analytics-service', '/analytics/me', { token })).data;
  expect(Math.abs(a.totalPL - (a.realizedPL + a.unrealizedPL)) < 0.0001, `${a.totalPL} vs ${a.realizedPL}+${a.unrealizedPL}`);
  expect(Math.abs(a.totalReturnPercent - Math.round((a.totalPL / 10_000) * 10_000) / 100) < 0.01, `return ${a.totalReturnPercent}`);
  return `P/L ${a.totalPL} (${a.totalReturnPercent}%)`;
});
await check("One user cannot see another user's portfolio", 'S4-QR2, ASR5', async () => {
  const other = await call('account-service', '/auth/register', { method: 'POST', body: { username: `${username}_b`, password: 'another-pass-2' } });
  const res = await call('portfolio-service', '/portfolios/me', { token: other.data.token });
  expect(res.status === 404, `HTTP ${res.status}`);
});
await check('Simultaneous buys cannot overspend', 'ASR6, S4-QR3', async () => {
  const reg = await call('account-service', '/auth/register', { method: 'POST', body: { username: `${username}_c`, password: 'third-pass-3' } });
  const t = reg.data.token;
  await call('portfolio-service', '/portfolios', { method: 'POST', token: t, body: { startingBalance: 1000 } });
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => placeTrade(t, { side: 'buy', ticker: 'AAPL', quantity: 1 })));
  const filled = outcomes.filter((r) => r.status === 201).length;
  const p = await portfolioOf(t);
  const expected = Math.floor(1000 / applePrice);
  expect(filled === expected && p.cash >= 0 && Math.abs(p.cash - (1000 - expected * applePrice)) < 0.01, `filled ${filled}, expected ${expected}, cash ${p.cash}`);
  return `8 concurrent orders: ${filled} filled, ${8 - filled} refused, cash ${p.cash}`;
});

console.log('\nResponse times (local; targets from PR2 Section 8)');
await check('Login, search, trade and analytics within their targets', 'S1-QR2, S2-QR1, S3-QR6, S5-QR3', async () => {
  const login = await timed(() => call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } }));
  const search = await timed(() => call('stock-service', '/stocks/search?ticker=MSFT'));
  const trade = await timed(() => placeTrade(token, { side: 'buy', ticker: 'MSFT', quantity: 1 }));
  const analytics = await timed(() => call('analytics-service', '/analytics/me', { token }));
  expect(login.ms < 2000 && search.ms < 3000 && trade.ms < 3000 && analytics.ms < 3000, 'a target was missed');
  return `login ${login.ms} ms, search ${search.ms} ms, trade ${trade.ms} ms, analytics ${analytics.ms} ms`;
});

console.log('\nDynamic provisioning and fault isolation');
await check('Planned shutdown of S5: removed from both registries immediately', 'ASR2, REG-FR2', async () => {
  await stack.stop('s5', 'SIGTERM');
  const { ms } = await timed(() => eventually(async () => !(await listed('primary', 'analytics-service')) && !(await listed('backup', 'analytics-service')), 3000, 50));
  return `gone from discovery ${ms} ms after SIGTERM`;
});
await check('With S5 down, login, search, trading and holdings still work', 'S5-QR1, ASR3', async () => {
  const analytics = await call('analytics-service', '/analytics/me', { token }).catch((err) => err);
  expect(analytics instanceof ServiceUnavailableError, 'analytics should be unavailable');
  const login = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } });
  const search = await call('stock-service', '/stocks/search?ticker=IBM');
  const trade = await placeTrade(token, { side: 'buy', ticker: 'IBM', quantity: 1 });
  const holdings = await call('portfolio-service', '/portfolios/me', { token });
  expect(login.status === 200 && search.status === 200 && trade.status === 201 && holdings.status === 200, 'something else failed');
});
await check('Restarted S5 registers again and works, with no other change', 'ASR1, ASR2', async () => {
  const { ms } = await timed(() => startAndRegister('s5', 'analytics-service'));
  const res = await call('analytics-service', '/analytics/me', { token });
  expect(res.status === 200, `HTTP ${res.status}`);
  return `back in discovery ${ms} ms after start`;
});
await check('Crashed S5 (no deregistration) is removed once heartbeats stop', 'REG-QR1, ASR2', async () => {
  await stack.stop('s5', 'SIGKILL');
  expect(await listed('primary', 'analytics-service'), 'should still be listed right after the crash');
  const { ms } = await timed(() => eventually(async () => !(await listed('primary', 'analytics-service')) && !(await listed('backup', 'analytics-service')), 7000, 100));
  await startAndRegister('s5', 'analytics-service');
  return `removed ${ms} ms after the crash (expiry set to 4 s for the test; 30 s in production)`;
});
await check('Rolling update: a new S5 instance starts, the old one stops, and S5 never leaves discovery', 'ASR1, ASR2', async () => {
  const instances = async () => (await fetchJson(`${urls.primary}/services/analytics-service`)).data?.instances ?? 0;
  const copy = stack.startCopy('s5', stack.find('s5').port + 50);
  await eventually(async () => (await instances()) === 2, 8000);
  let missing = 0;
  const watcher = setInterval(async () => {
    if (!(await listed('primary', 'analytics-service'))) missing += 1;
  }, 50);
  await stack.stop('s5', 'SIGTERM'); // the old instance deregisters itself
  await wait(1500); // one heartbeat from the new instance
  clearInterval(watcher);
  const res = await call('analytics-service', '/analytics/me', { token });
  const left = await instances();
  stack.start('s5'); // restore the original layout
  await eventually(async () => (await instances()) === 2, 8000);
  await copy.stop('SIGTERM');
  expect(missing === 0, `analytics-service was missing from discovery ${missing} time(s)`);
  expect(left === 1 && res.status === 200, `instances ${left}, analytics HTTP ${res.status}`);
  return 'stayed listed throughout; served by the new instance';
});
await check('S2 down: trades refused without changes; holdings and login still work', 'S3-QR4, ASR3', async () => {
  const before = await portfolioOf();
  await stack.stop('s2', 'SIGTERM');
  const trade = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1 });
  const value = await call('portfolio-service', '/portfolios/me/value', { token });
  const after = await portfolioOf();
  const login = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } });
  await startAndRegister('s2', 'stock-service');
  expect(trade.status === 503 && trade.data.error.code === 'STOCK_SERVICE_UNAVAILABLE', `trade gave ${trade.status}`);
  expect(value.status === 503 && value.data.error.code === 'STOCK_DATA_UNAVAILABLE', `value gave ${value.status}`);
  expect(after.cash === before.cash && login.status === 200, 'portfolio changed or login failed');
  return 'trade 503 STOCK_SERVICE_UNAVAILABLE, value 503, holdings 200';
});
await check('S4 down: trades refused, nothing changes; login and stock search still work', 'S3-QR4, ASR6, ASR3', async () => {
  const before = await portfolioOf();
  await stack.stop('s4', 'SIGTERM');
  const trade = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1 });
  const search = await call('stock-service', '/stocks/search?ticker=AAPL');
  const login = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } });
  await startAndRegister('s4', 'portfolio-service');
  const after = await portfolioOf();
  expect(trade.status === 503 && trade.data.error.code === 'PORTFOLIO_SERVICE_UNAVAILABLE', `trade gave ${trade.status}`);
  expect(search.status === 200 && login.status === 200, 'search or login failed');
  expect(after.cash === before.cash && JSON.stringify(after.holdings) === JSON.stringify(before.holdings), 'portfolio changed');
});
await check('S1 down: new logins fail, but logged-in users keep trading', 'ASR5, ASR3, S1-QR3', async () => {
  await stack.stop('s1', 'SIGTERM');
  const login = await call('account-service', '/auth/login', { method: 'POST', body: { username, password: 'correct-horse-1' } }).catch((err) => err);
  const trade = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1 });
  await startAndRegister('s1', 'account-service');
  expect(login instanceof ServiceUnavailableError, 'login should be unavailable');
  expect(trade.status === 201, `trade gave ${trade.status}`);
  return 'token verified by S3 and S4 without S1';
});

console.log('\nRegistry failover');
if (process.platform !== 'win32') {
  await check('Case A (hung): frozen primary times out once, then the backup answers', 'ASR4, CON-QR1', async () => {
    stack.signal('primary', 'SIGSTOP'); // accepts connections but never answers, like a stuck registry
    try {
      client = newClient();
      const first = await timed(() => client.lookup('trading-service'));
      const second = await timed(() => client.lookup('stock-service'));
      const trade = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1 });
      expect(first.ms >= 900 && first.ms < 2500, `first lookup took ${first.ms} ms`);
      expect(second.ms < 500, `second lookup took ${second.ms} ms; the primary should be skipped`);
      expect(trade.status === 201, `trade gave ${trade.status}`);
      return `first lookup ${first.ms} ms (1 s timeout, then backup); next lookup ${second.ms} ms (primary skipped); trade OK`;
    } finally {
      stack.signal('primary', 'SIGCONT');
    }
  });
}
await check('Case A (crash): primary process killed; lookups and trades go through the backup', 'ASR4, CON-QR1', async () => {
  await stack.stop('primary', 'SIGKILL');
  client = newClient();
  const lookup = await timed(() => client.lookup('trading-service'));
  const trade = await placeTrade(token, { side: 'buy', ticker: 'AAPL', quantity: 1 });
  const search = await client.search('');
  expect(trade.status === 201, `trade gave ${trade.status}`);
  expect(search.answeredBy[0] === 'backup' && search.services.length === 5, `search answered by ${search.answeredBy}`);
  return `first lookup ${lookup.ms} ms (a dead process refuses connections at once), trade OK, search answered by backup`;
});
await check('Case B: restarted primary starts empty; "not found" falls back to the backup', 'ASR4, REG-FR3', async () => {
  stack.start('primary');
  await stack.waitForHealth('primary');
  client = newClient(); // no memory of the earlier failure: asks the primary first
  const emptyAtStart = (await registryList('primary')).length < 5;
  const url = await client.lookup('portfolio-service');
  expect(url, 'lookup failed');
  const { ms } = await timed(() => eventually(async () => (await registryList('primary')).length === 5, 5000));
  return `primary ${emptyAtStart ? 'started with a partial list' : 'was already refilled'}; lookup still succeeded; list complete again ${ms} ms later via heartbeats`;
});
await check('Both registries down: running services keep serving known URLs; new lookups fail', 'ASR3 (known limit)', async () => {
  const s3url = await client.lookup('trading-service');
  await Promise.all([stack.stop('primary', 'SIGKILL'), stack.stop('backup', 'SIGKILL')]);
  client = newClient();
  const lookup = await client.lookup('trading-service').catch((err) => err);
  const health = await fetchJson(`${s3url}/health`);
  expect(lookup instanceof ServiceUnavailableError && health.status === 200, 'unexpected behaviour');
  stack.start('primary');
  stack.start('backup');
  await Promise.all([stack.waitForHealth('primary'), stack.waitForHealth('backup')]);
  const { ms } = await timed(() => eventually(async () => (await registryList('primary')).length === 5 && (await registryList('backup')).length === 5, 6000));
  return `both registries rebuilt their lists ${ms} ms after restarting`;
});

console.log('\nService consumer');
await check('Web app is served with its runtime registry settings', 'CON-FR1, CON-FR2, CON-FR3', async () => {
  const ui = stack.find('ui').url;
  const page = await fetch(ui).then((r) => r.text());
  const config = await fetch(`${ui}/config.js`).then((r) => r.text());
  expect(page.includes('<div id="root">') && config.includes(urls.primary) && config.includes(urls.backup), 'page or config missing');
});

await stack.stopAll('SIGTERM');

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
if (passed !== results.length) console.log(`\nLast log lines from the test stack:\n${logTail.join('\n')}`);

const reportIndex = process.argv.indexOf('--report');
if (reportIndex > 0) {
  const path = resolve(process.argv[reportIndex + 1] || 'e2e-results.md');
  const rows = results.map((r, i) => `| ${i + 1} | ${r.name} | ${r.requirements} | ${r.ok ? 'Pass' : '**Fail**'} | ${r.note.replace(/\|/g, '/')} |`);
  writeFileSync(
    path,
    [
      '# MockTrade end-to-end test results',
      '',
      `Generated by \`npm run test:e2e\` on ${new Date().toISOString()} (Node ${process.version}, ${process.platform}).`,
      '',
      'The test starts its own copy of the system on separate ports, with a 1 s heartbeat and a 4 s expiry instead of the',
      'production 10 s and 30 s, so that crash detection can be checked quickly. It uses seeded prices only, so no Alpha',
      'Vantage requests are spent. Response times are measured on one machine and are not cloud measurements.',
      '',
      '| # | Check | Requirements | Result | Observed |',
      '|---|---|---|---|---|',
      ...rows,
      '',
      `**${passed} of ${results.length} checks passed.**`,
      '',
    ].join('\n'),
  );
  console.log(`Report written to ${path}`);
}
process.exit(passed === results.length ? 0 : 1);
