/**
 * Publish-subscribe for registry changes, over Server-Sent Events (GET /events).
 *
 * The registry publishes "service-registered", "service-deregistered" and "service-expired";
 * any number of consumers subscribe and refresh their service list straight away, without the
 * user searching again. The registry does not know who the subscribers are. This is the
 * "where pub/sub would fit" design from PR2 Section 10.3: it stays inside the registry and the
 * consumer and never touches the trade path, which keeps synchronous REST.
 */
export function createEventHub({ keepAliveMs = 15_000 } = {}) {
  const subscribers = new Set();
  let nextId = 1;

  const send = (res, type, data) => {
    res.write(`id: ${nextId++}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Comment lines keep idle connections open through proxies (Code Engine closes silent ones).
  const keepAlive = setInterval(() => {
    for (const res of subscribers) res.write(': keep-alive\n\n');
  }, keepAliveMs);
  keepAlive.unref();

  return {
    subscribe(req, res, hello) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n'); // browsers reconnect after 3 s if the stream drops
      send(res, 'hello', hello);
      subscribers.add(res);
      req.on('close', () => subscribers.delete(res));
    },

    publish(type, data) {
      const event = { ...data, at: new Date().toISOString() };
      for (const res of subscribers) send(res, type, event);
    },

    count: () => subscribers.size,

    close() {
      clearInterval(keepAlive);
      for (const res of subscribers) res.end();
      subscribers.clear();
    },
  };
}
