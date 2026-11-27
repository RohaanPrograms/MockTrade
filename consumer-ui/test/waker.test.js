import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createWaker, wakeTargetsFrom } from '../waker.js';

/** A tiny HTTP server answering with handler(req) -> { status, body }, recording every request. */
async function fakeServer(handler) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    Promise.resolve(handler(req)).then(({ status = 200, body = {} }) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('wake targets come from WAKE_URLS, or from WAKE_APPS and the Code Engine domain variables', () => {
  assert.deepEqual(wakeTargetsFrom({ WAKE_URLS: 'http://a:1/, http://b:2' }), ['http://a:1', 'http://b:2']);
  assert.deepEqual(wakeTargetsFrom({ WAKE_APPS: 's1-account,s2-stock', CE_SUBDOMAIN: 'abc', CE_DOMAIN: 'us-east.codeengine.appdomain.cloud' }), [
    'https://s1-account.abc.us-east.codeengine.appdomain.cloud',
    'https://s2-stock.abc.us-east.codeengine.appdomain.cloud',
  ]);
  assert.deepEqual(wakeTargetsFrom({ WAKE_APPS: 's1-account' }), [], 'outside Code Engine WAKE_APPS alone does nothing');
  assert.deepEqual(wakeTargetsFrom({}), []);
});

test('a wake pings every component once and waits until the woken services are registered', async () => {
  const listed = new Set();
  const registry = await fakeServer((req) =>
    req.url === '/health' ? { body: { service: 'registry-primary' } } : { body: { services: [...listed].map((name) => ({ name })) } },
  );
  // The service "starts" when pinged and registers itself 150 ms later, like a cold start on Code Engine.
  const service = await fakeServer(() => {
    setTimeout(() => listed.add('stock-service'), 150);
    return { body: { status: 'ok', service: 'stock-service' } };
  });
  const wake = createWaker({ registries: [registry.url], targets: [service.url, registry.url], pollMs: 20 });

  const result = await wake();
  assert.equal(result.awake, 2, 'the registry is not pinged twice although it is also on the target list');
  assert.equal(result.total, 2);
  assert.deepEqual(result.notYetRegistered, []);
  assert.ok(listed.has('stock-service'));
  assert.equal(service.calls.filter((url) => url === '/health').length, 1);
  assert.ok(registry.calls.filter((url) => url === '/services').length >= 2, 'polled the registry until the service appeared');
  await Promise.all([registry.close(), service.close()]);
});

test('wakes are coalesced and limited to one per interval', async () => {
  const registry = await fakeServer((req) => (req.url === '/health' ? { body: { service: 'registry-primary' } } : { body: { services: [{ name: 'stock-service' }] } }));
  const service = await fakeServer(() => ({ body: { service: 'stock-service' } }));
  let clock = 0;
  const wake = createWaker({ registries: [registry.url], targets: [service.url], minIntervalMs: 20_000, now: () => clock });

  const [a, b] = await Promise.all([wake(), wake()]);
  assert.equal(a, b, 'concurrent calls share one wake');
  const again = await wake();
  assert.equal(again.cached, true, 'a second wake within the interval reuses the last result');
  assert.equal(service.calls.length, 1);
  clock += 20_001;
  await wake();
  assert.equal(service.calls.length, 2, 'after the interval a new wake pings again');
  await Promise.all([registry.close(), service.close()]);
});

test('a component that is down or deleted does not stop the others from waking', async () => {
  const registry = await fakeServer((req) => (req.url === '/health' ? { body: { service: 'registry-primary' } } : { body: { services: [{ name: 'stock-service' }] } }));
  const service = await fakeServer(() => ({ body: { service: 'stock-service' } }));
  const deleted = await fakeServer(() => ({ status: 404, body: {} })); // Code Engine answers 404 for a deleted app
  const wake = createWaker({ registries: [registry.url], targets: [service.url, deleted.url, 'http://127.0.0.1:9'], registrationWaitMs: 200, pollMs: 20 });

  const result = await wake();
  assert.equal(result.awake, 2);
  assert.equal(result.total, 4);
  assert.deepEqual(result.notYetRegistered, []);
  assert.equal(result.components.find((c) => c.url === 'http://127.0.0.1:9').error, 'unreachable');
  await Promise.all([registry.close(), service.close(), deleted.close()]);
});
