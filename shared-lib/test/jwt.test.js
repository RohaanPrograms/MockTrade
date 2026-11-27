import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createTokenSigner, createTokenVerifier, generateRsaKeyPair } from '../jwt.js';

const keys = generateRsaKeyPair();
const otherKeys = generateRsaKeyPair();
const sign = createTokenSigner(keys.privateKey);
const verify = createTokenVerifier(keys.publicKey);

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('a signed token verifies and keeps its claims', () => {
  const { token, expiresAt } = sign({ sub: 'user-1', username: 'alice' });
  const claims = verify(token);
  assert.equal(claims.sub, 'user-1');
  assert.equal(claims.username, 'alice');
  assert.ok(new Date(expiresAt) > new Date());
});

test('PEM keys written with literal \\n (as in .env files) are accepted', () => {
  const escaped = keys.publicKey.replace(/\n/g, '\\n');
  const { token } = sign({ sub: 'user-1' });
  assert.equal(createTokenVerifier(escaped)(token).sub, 'user-1');
});

test('a token with an altered payload is rejected', () => {
  const { token } = sign({ sub: 'user-1' });
  const [header, , signature] = token.split('.');
  const forged = `${header}.${b64({ sub: 'someone-else', iss: 'mocktrade-account-service', aud: 'mocktrade', exp: 9999999999 })}.${signature}`;
  assert.throws(() => verify(forged), /invalid signature/);
});

test('a token signed with a different key is rejected', () => {
  const { token } = createTokenSigner(otherKeys.privateKey)({ sub: 'user-1' });
  assert.throws(() => verify(token), /invalid signature/);
});

test('"alg: none" tokens are rejected', () => {
  const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'user-1', exp: 9999999999 })}.`;
  assert.throws(() => verify(token), /unsupported token algorithm/);
});

test('HS256 tokens that use the public key as the secret are rejected', () => {
  const input = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1', iss: 'mocktrade-account-service', aud: 'mocktrade', exp: 9999999999 })}`;
  const signature = createHmac('sha256', keys.publicKey).update(input).digest('base64url');
  assert.throws(() => verify(`${input}.${signature}`), /unsupported token algorithm/);
});

test('expired tokens are rejected', () => {
  const { token } = createTokenSigner(keys.privateKey, { expiresInSeconds: -120 })({ sub: 'user-1' });
  assert.throws(() => verify(token), /token expired/);
});

test('garbage is rejected as malformed', () => {
  for (const bad of ['', 'abc', 'a.b', 'a.b.c', null, 42]) {
    assert.throws(() => verify(bad));
  }
});
