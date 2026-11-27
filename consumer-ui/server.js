/**
 * Serves the built web app (dist/) and /config.js, which tells the browser where the two
 * registries are. The registry URLs come from environment variables at run time, so the same
 * image works locally and on Code Engine. The consumer is not a service: it does not register.
 *
 * With WAKE_APPS or WAKE_URLS set (the Code Engine deployment), GET /api/wake starts components that
 * scaled to zero while nobody was using MockTrade; see waker.js.
 */
import express from 'express';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWaker, wakeTargetsFrom } from './waker.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const port = Number(process.env.PORT || 8080);
const trim = (url) => url.replace(/\/+$/, '');
const registries = [process.env.REGISTRY_PRIMARY_URL || 'http://localhost:4000', process.env.REGISTRY_BACKUP_URL ?? 'http://localhost:4001']
  .filter(Boolean)
  .map(trim);
const log = (message) => console.log(`${new Date().toISOString()} INFO  [consumer-ui] ${message}`);

const wakeTargets = wakeTargetsFrom(process.env);
const wake = wakeTargets.length > 0 ? createWaker({ registries, targets: wakeTargets, log }) : null;
const browserConfig = {
  registries,
  lookupTimeoutMs: Number(process.env.LOOKUP_TIMEOUT_MS || 2000),
  wake: Boolean(wake),
  idleAfterMs: Number(process.env.WAKE_IDLE_MS || 10 * 60_000),
  keepAliveMs: Number(process.env.WAKE_KEEPALIVE_MS || 45_000),
};

if (!existsSync(join(dist, 'index.html'))) {
  console.error('consumer-ui: dist/ is missing. Run "npm run build" in consumer-ui first.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
  next();
});

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'consumer-ui', registries }));

app.get('/api/wake', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!wake) return res.json({ enabled: false });
  res.json({ enabled: true, ...(await wake()) });
});

app.get('/config.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(`window.MOCKTRADE_CONFIG = ${JSON.stringify(browserConfig)};\n`);
});

app.use('/assets', express.static(join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
app.use(express.static(dist, { maxAge: 0 }));
app.use((req, res) => res.sendFile(join(dist, 'index.html')));

const server = app.listen(port, () => {
  log(`Serving the web app on port ${port}; registries: ${registries.join(', ')}`);
  if (wake) log(`Scale-to-zero mode: /api/wake starts ${wakeTargets.length} components when someone uses the web app`);
});

const stop = (signal) => {
  log(`${signal} received: stopping`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
