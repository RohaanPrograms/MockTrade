/**
 * Starts and stops MockTrade components as local Node processes (no Docker needed).
 * Used by `npm run dev` and by the automated failover test.
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from './env.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PACKAGES = ['shared-lib', 'registry', 's1-account', 's2-stock', 's3-trading', 's4-portfolio', 's5-analytics', 'consumer-ui'];

const COLORS = { 'registry-primary': 36, 'registry-backup': 96, 's1-account': 35, 's2-stock': 33, 's3-trading': 32, 's4-portfolio': 34, 's5-analytics': 95, 'consumer-ui': 37 };

export function defineComponents({ portOffset = 0 } = {}) {
  const port = (n) => n + portOffset;
  const list = [
    { id: 'registry-primary', aliases: ['primary', 'rp', 'registry'], dir: 'registry', port: port(4000), env: { REGISTRY_ROLE: 'primary' } },
    { id: 'registry-backup', aliases: ['backup', 'rb'], dir: 'registry', port: port(4001), env: { REGISTRY_ROLE: 'backup' } },
    { id: 's1-account', aliases: ['s1', 'account'], dir: 's1-account', port: port(4101), dbUrl: 'DATABASE_URL_S1' },
    { id: 's2-stock', aliases: ['s2', 'stock'], dir: 's2-stock', port: port(4102) },
    { id: 's3-trading', aliases: ['s3', 'trading'], dir: 's3-trading', port: port(4103) },
    { id: 's4-portfolio', aliases: ['s4', 'portfolio'], dir: 's4-portfolio', port: port(4104), dbUrl: 'DATABASE_URL_S4' },
    { id: 's5-analytics', aliases: ['s5', 'analytics'], dir: 's5-analytics', port: port(4105) },
    { id: 'consumer-ui', aliases: ['ui', 'consumer', 'web'], dir: 'consumer-ui', port: port(8080), entry: 'server.js' },
  ];
  const registryPrimaryUrl = `http://localhost:${port(4000)}`;
  const registryBackupUrl = `http://localhost:${port(4001)}`;
  return list.map((c) => ({ entry: 'src/index.js', env: {}, ...c, url: `http://localhost:${c.port}`, registryPrimaryUrl, registryBackupUrl }));
}

export function createStack({ portOffset = 0, envOverrides = {}, print = (line) => process.stdout.write(`${line}\n`), color = process.stdout.isTTY } = {}) {
  const dotenv = loadEnvFile(join(ROOT, '.env'));
  const components = defineComponents({ portOffset });
  const running = new Map();
  const width = Math.max(...components.map((c) => c.id.length));

  const find = (name) => {
    const c = components.find((x) => x.id === name || x.aliases.includes(name));
    if (!c) throw new Error(`Unknown component "${name}". Try: ${components.map((x) => x.aliases[0]).join(', ')}`);
    return c;
  };

  const label = (c) => {
    const text = c.id.padEnd(width);
    return color ? `\x1b[${COLORS[c.id]}m${text}\x1b[0m` : text;
  };

  function envFor(c) {
    const base = { ...process.env, ...dotenv, ...envOverrides };
    return {
      ...base,
      PORT: String(c.port),
      PUBLIC_URL: c.url,
      REGISTRY_PRIMARY_URL: c.registryPrimaryUrl,
      REGISTRY_BACKUP_URL: c.registryBackupUrl,
      ...(c.dbUrl ? { DATABASE_URL: base[c.dbUrl] || '' } : {}),
      ...c.env,
    };
  }

  function pipe(c, stream) {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) if (line.trim()) print(`${label(c)} | ${line}`);
    });
  }

  function start(name) {
    const c = find(name);
    if (running.has(c.id)) return c;
    const child = spawn(process.execPath, [c.entry], { cwd: join(ROOT, c.dir), env: envFor(c), stdio: ['ignore', 'pipe', 'pipe'] });
    running.set(c.id, child);
    pipe(c, child.stdout);
    pipe(c, child.stderr);
    child.on('exit', (code, signal) => {
      if (running.get(c.id) === child) running.delete(c.id);
      print(`${label(c)} | process exited (${signal ?? `code ${code}`})`);
    });
    return c;
  }

  /** SIGTERM = planned shutdown (deregisters). SIGKILL = crash (the registry expires it after 30 s). */
  function stop(name, signal = 'SIGTERM') {
    const c = find(name);
    const child = running.get(c.id);
    if (!child) return Promise.resolve(false);
    return new Promise((resolve) => {
      child.once('exit', () => resolve(true));
      child.kill(signal);
    });
  }

  /** Starts an extra instance of a component on another port (to simulate a rolling update or scale-out). */
  function startCopy(name, port) {
    const c = find(name);
    const copy = { ...c, id: `${c.id}#2`, port, url: `http://localhost:${port}` };
    const child = spawn(process.execPath, [c.entry], { cwd: join(ROOT, c.dir), env: { ...envFor(c), PORT: String(port), PUBLIC_URL: copy.url }, stdio: ['ignore', 'pipe', 'pipe'] });
    const tag = { ...copy, id: c.id };
    pipe(tag, child.stdout);
    pipe(tag, child.stderr);
    return {
      url: copy.url,
      stop: (signal = 'SIGTERM') =>
        new Promise((resolve) => {
          if (child.exitCode !== null) return resolve(false);
          child.once('exit', () => resolve(true));
          child.kill(signal);
        }),
    };
  }

  /** Sends a signal without waiting for exit (e.g. SIGSTOP/SIGCONT to freeze and resume a process). */
  function signal(name, sig) {
    const child = running.get(find(name).id);
    if (child) child.kill(sig);
    return Boolean(child);
  }

  async function waitForHealth(name, timeoutMs = 20_000) {
    const c = find(name);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${c.url}/health`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return true;
      } catch {
        // not up yet
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`${c.id} did not become healthy within ${timeoutMs / 1000} s`);
  }

  async function stopAll(signal = 'SIGTERM') {
    await Promise.all([...running.keys()].map((id) => stop(id, signal)));
  }

  return { components, find, start, startCopy, stop, signal, stopAll, waitForHealth, isRunning: (name) => running.has(find(name).id), env: { ...dotenv, ...envOverrides } };
}
