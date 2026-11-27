#!/usr/bin/env node
/**
 * Runs the whole system locally: both registries, S1–S5 and the web app, each as its own process.
 * Type commands while it runs to demonstrate dynamic provisioning and failures:
 *
 *   stop s5      planned shutdown: the service deregisters and disappears at once
 *   kill s5      crash: no deregistration; the registries drop it after 30 s without heartbeats
 *   start s5     start it again: it registers and reappears
 *   kill primary / start primary    registry failover (lookups move to the backup)
 *   status       what is running        help    list commands        quit    stop everything
 */
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import readline from 'node:readline';
import { createStack, ROOT } from './lib/stack.js';

if (!existsSync(join(ROOT, '.env'))) {
  console.error('No .env file. Run "npm run setup" first.');
  process.exit(1);
}

const stack = createStack();
const env = stack.env;

// Start the private local PostgreSQL cluster if .env points at it (scripts/local-postgres.sh).
const usesLocalCluster = [env.DATABASE_URL_S1, env.DATABASE_URL_S4].some((url) => /@localhost:5433\//.test(url || ''));
if (usesLocalCluster && process.platform !== 'win32' && !process.argv.includes('--no-db')) {
  const result = spawnSync('sh', [join(ROOT, 'scripts', 'local-postgres.sh'), 'start'], { stdio: 'inherit' });
  if (result.status !== 0) console.warn('Could not start the local PostgreSQL cluster; S1 and S4 will retry until a database is reachable.');
}

if (!existsSync(join(ROOT, 'consumer-ui', 'dist', 'index.html'))) {
  console.log('Building the web app first…');
  spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: join(ROOT, 'consumer-ui'), stdio: 'inherit', shell: process.platform === 'win32' });
}

const ui = stack.find('ui');
const order = ['registry-primary', 'registry-backup', 's1-account', 's2-stock', 's3-trading', 's4-portfolio', 's5-analytics', 'consumer-ui'];

order.slice(0, 2).forEach((id) => stack.start(id));
await Promise.all(order.slice(0, 2).map((id) => stack.waitForHealth(id).catch((err) => console.error(err.message))));
order.slice(2).forEach((id) => stack.start(id));
await stack.waitForHealth('consumer-ui').catch((err) => console.error(err.message));

console.log(`
  MockTrade is running.
    Web app (Service Consumer):  ${ui.url}
    Primary registry dashboard:  ${stack.find('primary').url}
    Backup registry dashboard:   ${stack.find('backup').url}
  Commands: stop <name> | kill <name> | start <name> | status | help | quit
  Names: primary, backup, s1, s2, s3, s4, s5, ui
`);

let quitting = false;
async function quit() {
  if (quitting) return;
  quitting = true;
  console.log('Stopping everything (services deregister first)…');
  const services = order.filter((id) => !id.startsWith('registry'));
  await Promise.all(services.map((id) => stack.stop(id)));
  await Promise.all(['registry-primary', 'registry-backup'].map((id) => stack.stop(id)));
  process.exit(0);
}

process.on('SIGINT', quit);
process.on('SIGTERM', quit);

// Commands are read from stdin (a terminal, or a pipe for scripted demos). End of input does not stop the stack.
{
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    const [command, name] = line.trim().split(/\s+/);
    try {
      if (!command) return;
      if (command === 'quit' || command === 'exit') return quit();
      if (command === 'help') return console.log('stop <name> | kill <name> | start <name> | restart <name> | status | quit');
      if (command === 'status') {
        for (const c of stack.components) console.log(`  ${stack.isRunning(c.id) ? '●' : '○'} ${c.id.padEnd(18)} ${c.url}`);
        return;
      }
      if (!name) return console.log(`Usage: ${command} <name>`);
      if (command === 'stop') return console.log((await stack.stop(name, 'SIGTERM')) ? `Stopped ${name} (planned shutdown)` : `${name} is not running`);
      if (command === 'kill') return console.log((await stack.stop(name, 'SIGKILL')) ? `Killed ${name} (simulated crash)` : `${name} is not running`);
      if (command === 'start') return console.log(`Starting ${stack.start(name).id}`);
      if (command === 'restart') {
        await stack.stop(name);
        return console.log(`Restarting ${stack.start(name).id}`);
      }
      console.log(`Unknown command "${command}". Type help.`);
    } catch (err) {
      console.log(err.message);
    }
  });
}
