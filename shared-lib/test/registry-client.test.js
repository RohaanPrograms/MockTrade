import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRegistryClient, callService, ServiceUnavailableError } from '../registry-client.js';
import { silentLogger } from '../logger.js';

/** A fake registry whose replies are decided by `handler(call)`. */
function fakeServer(handler) {
  return new Promise((resolve) => {
    const calls = [];
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const call = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      calls.push(call);
      const reply = (await handler(call)) ?? { status: 404, body: { error: { code: 'NOT_FOUND' } } };
      if (reply.hang) return; // never answers: simulates a registry that is up but stuck
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        calls,
        close: () => {
          server.closeAllConnections();
          return new Promise((done) => server.close(done));
        },
      }),
    );
  });
}

/** A URL where nothing is listening: simulates a registry that has crashed. */
async function deadUrl() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

const found = (url) => ({ status: 200, body: { name: 'trading-service', url } });

test('lookup asks the primary first and caches the URL', async () => {
  const primary = await fakeServer(() => found('http://trading.example'));
  const backup = await fakeServer(() => found('http://wrong.example'));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, logger: silentLogger });

  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  assert.equal(primary.calls.length, 1, 'second lookup should come from the 30 s URL cache');
  assert.equal(backup.calls.length, 0);
  await Promise.all([primary.close(), backup.close()]);
});

test('Case A: primary down -> backup answers, and the primary is skipped afterwards', async () => {
  const backup = await fakeServer(() => found('http://trading.example'));
  const client = createRegistryClient({ primaryUrl: await deadUrl(), backupUrl: backup.url, urlCacheTtlMs: 0, logger: silentLogger });

  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  assert.ok(client.status().registries[0].skippedUntil, 'primary should be marked down');
  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  assert.equal(backup.calls.length, 2);
  await backup.close();
});

test('Case A: a primary that hangs is abandoned after the lookup timeout', async () => {
  const primary = await fakeServer(() => ({ hang: true }));
  const backup = await fakeServer(() => found('http://trading.example'));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, lookupTimeoutMs: 200, logger: silentLogger });

  const started = Date.now();
  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 190 && elapsed < 1500, `failover took ${elapsed} ms`);
  await Promise.all([primary.close(), backup.close()]);
});

test('Case B: "not found" from a just-restarted primary is not final; the backup is asked', async () => {
  const primary = await fakeServer(() => ({ status: 404, body: { error: { code: 'NOT_FOUND' } } }));
  const backup = await fakeServer(() => found('http://trading.example'));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, logger: silentLogger });

  assert.equal(await client.lookup('trading-service'), 'http://trading.example');
  assert.equal(client.status().registries[0].skippedUntil, null, 'a 404 is an answer, so the primary is not marked down');
  await Promise.all([primary.close(), backup.close()]);
});

test('a service missing from both registries is reported as unavailable', async () => {
  const primary = await fakeServer(() => null);
  const backup = await fakeServer(() => null);
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, logger: silentLogger });

  await assert.rejects(client.lookup('analytics-service'), (err) => err instanceof ServiceUnavailableError && /not registered/.test(err.message));
  await Promise.all([primary.close(), backup.close()]);
});

test('search merges lists while the answering registry is still warming up', async () => {
  const primary = await fakeServer(() => ({ status: 200, body: { warmingUp: true, services: [{ name: 'stock-service' }] } }));
  const backup = await fakeServer(() => ({ status: 200, body: { warmingUp: false, services: [{ name: 'stock-service' }, { name: 'trading-service' }] } }));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, logger: silentLogger });

  const result = await client.search('');
  assert.deepEqual(result.services.map((s) => s.name), ['stock-service', 'trading-service']);
  assert.deepEqual(result.answeredBy, ['primary', 'backup']);
  await Promise.all([primary.close(), backup.close()]);
});

test('search uses the primary alone once it is warm', async () => {
  const primary = await fakeServer(() => ({ status: 200, body: { warmingUp: false, services: [{ name: 'stock-service' }] } }));
  const backup = await fakeServer(() => ({ status: 200, body: { services: [] } }));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, logger: silentLogger });

  const result = await client.search('stock');
  assert.deepEqual(result.answeredBy, ['primary']);
  assert.equal(primary.calls[0].url, '/services?q=stock');
  assert.equal(backup.calls.length, 0);
  await Promise.all([primary.close(), backup.close()]);
});

test('registerAndBeat writes to both registries with the service key; shutdown deregisters from both', async () => {
  let primaryKnowsUs = false;
  const primary = await fakeServer((call) => {
    if (call.method === 'POST') primaryKnowsUs = true;
    // The first heartbeat gets a 404, as if the registry restarted: the client must register again.
    if (call.method === 'PUT' && primaryKnowsUs) {
      primaryKnowsUs = false;
      return { status: 404, body: {} };
    }
    return { status: 200, body: {} };
  });
  const backup = await fakeServer(() => ({ status: 200, body: {} }));
  const client = createRegistryClient({ primaryUrl: primary.url, backupUrl: backup.url, serviceKey: 'secret', heartbeatIntervalMs: 40, logger: silentLogger });

  const entry = { name: 'stock-service', description: 'Prices', url: 'http://stock.example', page: '/stocks' };
  await client.registerAndBeat(entry);
  await new Promise((resolve) => setTimeout(resolve, 130));
  await client.shutdown();

  for (const registry of [primary, backup]) {
    assert.equal(registry.calls[0].method, 'POST');
    assert.deepEqual(registry.calls[0].body, { ...entry, instanceId: client.instanceId });
    assert.ok(registry.calls.every((c) => c.headers['x-service-key'] === 'secret'));
    assert.ok(registry.calls.some((c) => c.method === 'PUT' && c.url === '/services/stock-service/heartbeat' && c.body.instanceId === client.instanceId));
    assert.equal(registry.calls.at(-1).method, 'DELETE');
    assert.equal(registry.calls.at(-1).url, `/services/stock-service?instance=${client.instanceId}`, 'only this instance is deregistered');
  }
  const primaryPosts = primary.calls.filter((c) => c.method === 'POST').length;
  assert.ok(primaryPosts >= 2, 'a 404 heartbeat should trigger a fresh registration');
  await Promise.all([primary.close(), backup.close()]);
});

test('a failed registration is retried after retryDelayMs, not after a whole heartbeat interval', async () => {
  let refuse = true; // the registry is still starting up (or waking from zero instances on Code Engine)
  const registry = await fakeServer(() => (refuse ? { status: 503, body: {} } : { status: 201, body: {} }));
  const client = createRegistryClient({ primaryUrl: registry.url, serviceKey: 'k', heartbeatIntervalMs: 60_000, retryDelayMs: 40, logger: silentLogger });

  await client.registerAndBeat({ name: 'stock-service', description: 'Prices', url: 'http://stock.example', page: '/stocks' });
  assert.equal(registry.calls.length, 1, 'first attempt refused');
  refuse = false;
  await new Promise((resolve) => setTimeout(resolve, 150));
  const writes = registry.calls.filter((c) => c.method !== 'DELETE');
  assert.ok(writes.length >= 2, 'retried well before the 60 s heartbeat interval');
  const settled = writes.length;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(registry.calls.length, settled, 'after a success it waits for the normal heartbeat interval again');
  await client.shutdown();
  assert.equal(registry.calls.at(-1).method, 'DELETE');
  await registry.close();
});

test('callService drops a dead cached URL, looks the service up again and retries once', async () => {
  const live = await fakeServer(() => ({ status: 200, body: { ok: true } }));
  const dead = await deadUrl();
  let answer = dead;
  const registry = await fakeServer(() => found(answer));
  const client = createRegistryClient({ primaryUrl: registry.url, logger: silentLogger });

  await client.lookup('trading-service'); // caches the dead URL
  answer = live.url; // the service came back somewhere else
  const res = await callService(client, 'trading-service', '/health');
  assert.equal(res.status, 200);
  assert.equal(registry.calls.length, 2);
  await Promise.all([live.close(), registry.close()]);
});
