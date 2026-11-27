import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTokenSigner, createTokenVerifier, generateRsaKeyPair, silentLogger } from '@mocktrade/shared-lib';
import { createAccountApp } from '../src/app.js';
import { createMemoryUserRepository } from '../src/users.js';
import { createLoginLimiter } from '../src/loginLimiter.js';
import { hashPassword, verifyPassword } from '../src/passwords.js';

const keys = generateRsaKeyPair();
const verifyToken = createTokenVerifier(keys.publicKey);

async function startAccountService() {
  const users = createMemoryUserRepository();
  const app = createAccountApp({
    users,
    signToken: createTokenSigner(keys.privateKey),
    verifyToken,
    logger: silentLogger,
    loginLimiter: createLoginLimiter({ maxFailures: 3 }),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { users, call, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('passwords are stored as salted scrypt hashes, never as plain text (S1-QR1)', async () => {
  const a = await hashPassword('correct horse battery');
  const b = await hashPassword('correct horse battery');
  assert.notEqual(a, b, 'random salt: same password, different hash');
  assert.ok(!a.includes('correct horse'));
  assert.equal(await verifyPassword('correct horse battery', a), true);
  assert.equal(await verifyPassword('wrong password', a), false);
});

test('register creates an account, hashes the password and returns a verifiable token (S1-FR1, FR6)', async () => {
  const s = await startAccountService();
  const res = await s.call('POST', '/auth/register', { username: 'Alice', password: 'password123', displayName: 'Alice A.' });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.username, 'alice', 'usernames are case-insensitive');
  const claims = verifyToken(res.body.token);
  assert.equal(claims.sub, res.body.user.id);

  const stored = await s.users.findByUsername('alice');
  assert.match(stored.passwordHash, /^scrypt\$/);
  assert.equal((await s.call('POST', '/auth/register', { username: 'ALICE', password: 'password456' })).status, 409);
  await s.close();
});

test('registration input is validated', async () => {
  const s = await startAccountService();
  assert.equal((await s.call('POST', '/auth/register', { username: 'a', password: 'password123' })).body.error.code, 'INVALID_USERNAME');
  assert.equal((await s.call('POST', '/auth/register', { username: 'bob', password: 'short' })).body.error.code, 'WEAK_PASSWORD');
  assert.equal((await s.call('POST', '/auth/register', {})).status, 400);
  await s.close();
});

test('login accepts valid credentials and rejects invalid ones with one message (S1-FR2, FR3)', async () => {
  const s = await startAccountService();
  await s.call('POST', '/auth/register', { username: 'carol', password: 'password123' });

  const ok = await s.call('POST', '/auth/login', { username: 'CAROL', password: 'password123' });
  assert.equal(ok.status, 200);
  assert.equal(verifyToken(ok.body.token).username, 'carol');

  const wrongPassword = await s.call('POST', '/auth/login', { username: 'carol', password: 'nope-nope' });
  const unknownUser = await s.call('POST', '/auth/login', { username: 'nobody', password: 'password123' });
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownUser.status, 401);
  assert.equal(wrongPassword.body.error.message, unknownUser.body.error.message);
  await s.close();
});

test('repeated wrong passwords are throttled', async () => {
  const s = await startAccountService();
  await s.call('POST', '/auth/register', { username: 'dave', password: 'password123' });
  for (let i = 0; i < 3; i++) await s.call('POST', '/auth/login', { username: 'dave', password: 'bad-password' });
  const blocked = await s.call('POST', '/auth/login', { username: 'dave', password: 'password123' });
  assert.equal(blocked.status, 429);
  await s.close();
});

test('logout and /auth/me need a valid token (S1-FR4, FR5)', async () => {
  const s = await startAccountService();
  const { body } = await s.call('POST', '/auth/register', { username: 'erin', password: 'password123' });
  assert.equal((await s.call('GET', '/auth/me')).status, 401);
  assert.equal((await s.call('GET', '/auth/me', undefined, `${body.token}x`)).status, 401);
  const me = await s.call('GET', '/auth/me', undefined, body.token);
  assert.equal(me.body.user.id, body.user.id);
  assert.equal((await s.call('POST', '/auth/logout', undefined, body.token)).status, 200);
  await s.close();
});
