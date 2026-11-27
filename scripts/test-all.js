#!/usr/bin/env node
/** Runs every package's unit tests. S4's database tests use DATABASE_URL_S4 from .env (or TEST_DATABASE_URL). */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loadEnvFile } from './lib/env.js';
import { PACKAGES, ROOT } from './lib/stack.js';

const dotenv = loadEnvFile(join(ROOT, '.env'));
const env = { ...process.env, TEST_DATABASE_URL: process.env.TEST_DATABASE_URL || dotenv.DATABASE_URL_S4 || '' };
if (/@localhost:5433\//.test(env.TEST_DATABASE_URL) && process.platform !== 'win32') {
  spawnSync('sh', [join(ROOT, 'scripts', 'local-postgres.sh'), 'start'], { stdio: 'inherit' });
}

const isWindows = process.platform === 'win32';
const results = [];
for (const dir of PACKAGES.filter((p) => p !== 'consumer-ui')) {
  console.log(`\n=== ${dir} ===`);
  const run = spawnSync(isWindows ? 'npm.cmd' : 'npm', ['test', '--silent'], { cwd: join(ROOT, dir), env, stdio: 'inherit', shell: isWindows });
  results.push({ dir, ok: run.status === 0 });
}

console.log('\nSummary');
for (const { dir, ok } of results) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${dir}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
