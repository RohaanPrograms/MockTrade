#!/usr/bin/env node
/**
 * One-time local set-up:
 *   1. creates .env with a new service key and a new RSA key pair for signing tokens
 *      (ALPHA_VANTAGE_API_KEY is taken from your environment if set),
 *   2. installs dependencies in every package,
 *   3. builds the web app.
 *
 *   npm run setup                # everything
 *   npm run setup -- --no-install
 */
import { existsSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { PACKAGES, ROOT } from './lib/stack.js';

const envPath = join(ROOT, '.env');
const oneLine = (pem) => `"${pem.trim().replace(/\n/g, '\\n')}"`;

if (existsSync(envPath)) {
  console.log('.env already exists; keeping it (delete it to generate new keys).');
} else {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const lines = [
    '# Local settings for MockTrade, created by `npm run setup`. NEVER commit this file.',
    '',
    '# Shared secret for registry writes and internal routes (REG-QR2, PR2 Section 9).',
    `SERVICE_KEY=${randomBytes(32).toString('hex')}`,
    '',
    '# S1 signs tokens with the private key; every other service verifies them with the public key.',
    `JWT_PRIVATE_KEY=${oneLine(privateKey)}`,
    `JWT_PUBLIC_KEY=${oneLine(publicKey)}`,
    '',
    '# Free key from https://www.alphavantage.co/support/#api-key (25 requests/day). Empty = seeded prices only.',
    `ALPHA_VANTAGE_API_KEY=${process.env.ALPHA_VANTAGE_API_KEY || ''}`,
    '',
    '# Databases: one login per service. These match scripts/local-postgres.sh and docker-compose.yml.',
    'DATABASE_URL_S1=postgres://s1_user:s1_local_password@localhost:5433/mocktrade_accounts',
    'DATABASE_URL_S4=postgres://s4_user:s4_local_password@localhost:5433/mocktrade_portfolio',
    '',
  ];
  writeFileSync(envPath, lines.join('\n'), { mode: 0o600 });
  console.log('Created .env with a new service key and token key pair.');
}

if (process.argv.includes('--no-install')) process.exit(0);

const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';
const run = (args, cwd) => {
  const result = spawnSync(npm, args, { cwd, stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) {
    console.error(`"npm ${args.join(' ')}" failed in ${cwd}`);
    process.exit(result.status ?? 1);
  }
};

for (const dir of PACKAGES) {
  console.log(`\n> Installing ${dir}`);
  run(['install', '--no-audit', '--no-fund'], join(ROOT, dir));
}
console.log('\n> Building the web app');
run(['run', 'build'], join(ROOT, 'consumer-ui'));
console.log('\nSet-up complete. Start everything with: npm run dev');
