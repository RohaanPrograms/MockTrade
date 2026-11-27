/**
 * Serves the built web app (dist/) and /config.js, which tells the browser where the two
 * registries are. The registry URLs come from environment variables at run time, so the same
 * image works locally and on Code Engine. The consumer is not a service: it does not register.
 */
import express from 'express';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const port = Number(process.env.PORT || 8080);
const trim = (url) => url.replace(/\/+$/, '');
const registries = [process.env.REGISTRY_PRIMARY_URL || 'http://localhost:4000', process.env.REGISTRY_BACKUP_URL ?? 'http://localhost:4001']
  .filter(Boolean)
  .map(trim);
const browserConfig = { registries, lookupTimeoutMs: Number(process.env.LOOKUP_TIMEOUT_MS || 2000) };

const log = (message) => console.log(`${new Date().toISOString()} INFO  [consumer-ui] ${message}`);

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

app.get('/config.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'no-store').send(`window.MOCKTRADE_CONFIG = ${JSON.stringify(browserConfig)};\n`);
});

app.use('/assets', express.static(join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
app.use(express.static(dist, { maxAge: 0 }));
app.use((req, res) => res.sendFile(join(dist, 'index.html')));

const server = app.listen(port, () => log(`Serving the web app on port ${port}; registries: ${registries.join(', ')}`));

const stop = (signal) => {
  log(`${signal} received: stopping`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.once('SIGTERM', () => stop('SIGTERM'));
process.once('SIGINT', () => stop('SIGINT'));
