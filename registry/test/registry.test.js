import { test } from 'node:test';
import assert from 'node:assert/strict';
import { silentLogger } from '@mocktrade/shared-lib';
import { createRegistryApp } from '../src/app.js';

const KEY = 'test-service-key';
const entry = { name: 'stock-service', description: 'Search stocks and get prices', url: 'http://stock.example/', page: '/stocks' };

/** Starts a registry on a random port with a controllable clock. */
async function startRegistry(options = {}) {
  const clock = { t: 1_000_000 };
  const registry = createRegistryApp({ role: 'primary', serviceKey: KEY, expiryMs: 30_000, warmupMs: 15_000, logger: silentLogger, now: () => clock.t, ...options });
  const server = await new Promise((resolve) => {
    const s = registry.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, key = KEY) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Service-Key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return {
    base,
    clock,
    call,
    registry,
    close: () => {
      registry.close();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test('writes need the service key (REG-QR2)', async () => {
  const r = await startRegistry();
  assert.equal((await r.call('POST', '/services', entry, null)).status, 401);
  assert.equal((await r.call('POST', '/services', entry, 'wrong-key')).status, 401);
  assert.equal((await r.call('PUT', '/services/stock-service/heartbeat', entry, null)).status, 401);
  assert.equal((await r.call('DELETE', '/services/stock-service', undefined, null)).status, 401);
  await r.close();
});

test('register, look up and search (REG-FR1, FR4, FR5)', async () => {
  const r = await startRegistry();
  const created = await r.call('POST', '/services', entry);
  assert.equal(created.status, 201);
  assert.equal(created.body.url, 'http://stock.example', 'trailing slash removed');
  assert.equal((await r.call('POST', '/services', entry)).status, 200, 're-registering is an update');

  const found = await r.call('GET', '/services/stock-service');
  assert.equal(found.status, 200);
  assert.equal(found.body.page, '/stocks');

  const byName = await r.call('GET', '/services?q=STOCK');
  assert.deepEqual(byName.body.services.map((s) => s.name), ['stock-service']);
  const byDescription = await r.call('GET', '/services?q=prices');
  assert.equal(byDescription.body.services.length, 1);
  assert.deepEqual(Object.keys(byDescription.body.services[0]).slice(0, 3), ['name', 'description', 'url']);
  assert.equal((await r.call('GET', '/services?q=analytics')).body.services.length, 0);
  assert.equal((await r.call('GET', '/services/analytics-service')).status, 404);
  await r.close();
});

test('invalid entries are rejected', async () => {
  const r = await startRegistry();
  for (const bad of [{ ...entry, name: 'Bad Name' }, { ...entry, url: 'ftp://x' }, { ...entry, url: undefined }, { ...entry, page: 'stocks' }]) {
    assert.equal((await r.call('POST', '/services', bad)).status, 400, JSON.stringify(bad));
  }
  await r.close();
});

test('a service with no heartbeat for 30 s is never returned, even before the sweep runs (REG-QR1)', async () => {
  const r = await startRegistry();
  await r.call('POST', '/services', entry);
  r.clock.t += 29_000;
  assert.equal((await r.call('GET', '/services/stock-service')).status, 200);
  assert.equal((await r.call('PUT', '/services/stock-service/heartbeat', entry)).status, 200);
  r.clock.t += 30_000;
  assert.equal((await r.call('GET', '/services/stock-service')).status, 200, 'the heartbeat restarted the 30 s window');
  r.clock.t += 1_000;
  assert.equal((await r.call('GET', '/services/stock-service')).status, 404);
  assert.equal((await r.call('GET', '/services')).body.services.length, 0);
  await r.close();
});

test('a heartbeat re-creates the entry after a registry restart (REG-FR3)', async () => {
  const r = await startRegistry(); // brand new registry: empty list, as after a restart
  const beat = await r.call('PUT', '/services/stock-service/heartbeat', entry);
  assert.equal(beat.status, 201);
  assert.equal((await r.call('GET', '/services/stock-service')).status, 200);
  assert.equal((await r.call('PUT', '/services/trading-service/heartbeat', {})).status, 404, 'nothing to re-create it from');
  await r.close();
});

test('deregistering removes the service immediately and is idempotent (REG-FR2)', async () => {
  const r = await startRegistry();
  await r.call('POST', '/services', entry);
  assert.equal((await r.call('DELETE', '/services/stock-service')).status, 204);
  assert.equal((await r.call('GET', '/services/stock-service')).status, 404);
  assert.equal((await r.call('DELETE', '/services/stock-service')).status, 204);
  await r.close();
});

test('a service stays listed while any of its instances runs (rolling update / scale-out)', async () => {
  const r = await startRegistry();
  assert.equal((await r.call('POST', '/services', { ...entry, instanceId: 'old-revision' })).status, 201);
  assert.equal((await r.call('POST', '/services', { ...entry, instanceId: 'new-revision' })).status, 200, 'second instance joins the same entry');
  assert.equal((await r.call('GET', '/services/stock-service')).body.instances, 2);

  assert.equal((await r.call('DELETE', '/services/stock-service?instance=old-revision')).status, 204);
  const afterOld = await r.call('GET', '/services/stock-service');
  assert.equal(afterOld.status, 200, 'the new revision keeps the service listed');
  assert.equal(afterOld.body.instances, 1);

  await r.call('DELETE', '/services/stock-service?instance=new-revision');
  assert.equal((await r.call('GET', '/services/stock-service')).status, 404, 'gone once the last instance leaves');
  await r.close();
});

test('a crashed instance expires on its own while a healthy one keeps the service listed', async () => {
  const r = await startRegistry();
  await r.call('POST', '/services', { ...entry, instanceId: 'a' });
  await r.call('POST', '/services', { ...entry, instanceId: 'b' });
  r.clock.t += 20_000;
  await r.call('PUT', '/services/stock-service/heartbeat', { ...entry, instanceId: 'b' }); // only b is alive
  r.clock.t += 15_000; // a: 35 s without a heartbeat, b: 15 s
  const found = await r.call('GET', '/services/stock-service');
  assert.equal(found.status, 200);
  assert.equal(found.body.instances, 1);
  await r.close();
});

test('a freshly started registry reports that it is warming up', async () => {
  const r = await startRegistry();
  assert.equal((await r.call('GET', '/services')).body.warmingUp, true);
  r.clock.t += 15_000;
  assert.equal((await r.call('GET', '/services')).body.warmingUp, false);
  assert.equal((await r.call('GET', '/health')).body.role, 'primary');
  await r.close();
});

test('subscribers receive change events (pub/sub over SSE)', async () => {
  const r = await startRegistry();
  const controller = new AbortController();
  const res = await fetch(`${r.base}/events`, { signal: controller.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let received = '';
  const waitFor = async (text) => {
    while (!received.includes(text)) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream closed');
      received += decoder.decode(value);
    }
  };

  await waitFor('event: hello');
  await r.call('POST', '/services', entry);
  await waitFor('event: service-registered');
  await r.call('DELETE', '/services/stock-service');
  await waitFor('event: service-deregistered');
  assert.match(received, /"name":"stock-service"/);
  controller.abort();
  await r.close();
});
