/**
 * Signed, expiring user tokens (S1-FR6, ASR5).
 *
 * S1 signs tokens with its PRIVATE key (RS256). Every other service verifies them with the
 * PUBLIC key, so services can check a token without calling S1 (S1 can be down and logged-in
 * users carry on) but cannot create one (a compromised S5 cannot pose as a user). PR2 Section 9.5.
 *
 * Built on node:crypto only. Verification accepts RS256 and nothing else, which rules out the
 * classic "alg: none" and "HS256 with the public key as the secret" attacks.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export const TOKEN_ISSUER = 'mocktrade-account-service';
export const TOKEN_AUDIENCE = 'mocktrade';

export class TokenError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TokenError';
  }
}

/** Accepts PEM text with real newlines or with literal "\n" (handy in .env files and secrets). */
export function normalisePem(pem) {
  return typeof pem === 'string' ? pem.replace(/\\n/g, '\n').trim() : pem;
}

const encode = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

export function createTokenSigner(privateKeyPem, { expiresInSeconds = 3600, issuer = TOKEN_ISSUER, audience = TOKEN_AUDIENCE } = {}) {
  const key = createPrivateKey(normalisePem(privateKeyPem));
  if (key.asymmetricKeyType !== 'rsa') throw new Error('JWT_PRIVATE_KEY must be an RSA private key');

  return function signToken(claims) {
    const issuedAt = Math.floor(Date.now() / 1000);
    const payload = { ...claims, iss: issuer, aud: audience, iat: issuedAt, exp: issuedAt + expiresInSeconds };
    const signingInput = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(payload)}`;
    const signature = sign('sha256', Buffer.from(signingInput), key).toString('base64url');
    return { token: `${signingInput}.${signature}`, expiresAt: new Date(payload.exp * 1000).toISOString() };
  };
}

export function createTokenVerifier(publicKeyPem, { issuer = TOKEN_ISSUER, audience = TOKEN_AUDIENCE, clockToleranceSeconds = 30 } = {}) {
  const key = createPublicKey(normalisePem(publicKeyPem));
  if (key.asymmetricKeyType !== 'rsa') throw new Error('JWT_PUBLIC_KEY must be an RSA public key');

  return function verifyToken(token) {
    if (typeof token !== 'string' || token.length > 4096) throw new TokenError('missing or oversized token');
    const parts = token.split('.');
    if (parts.length !== 3) throw new TokenError('malformed token');
    const [encodedHeader, encodedPayload, encodedSignature] = parts;

    let header;
    let payload;
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new TokenError('malformed token');
    }
    if (header?.alg !== 'RS256') throw new TokenError('unsupported token algorithm');

    const valid = verify('sha256', Buffer.from(`${encodedHeader}.${encodedPayload}`), key, Buffer.from(encodedSignature, 'base64url'));
    if (!valid) throw new TokenError('invalid signature');

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp + clockToleranceSeconds < nowSeconds) throw new TokenError('token expired');
    if (typeof payload.nbf === 'number' && payload.nbf - clockToleranceSeconds > nowSeconds) throw new TokenError('token not active yet');
    if (payload.iss !== issuer) throw new TokenError('unexpected issuer');
    if (payload.aud !== audience) throw new TokenError('unexpected audience');
    if (typeof payload.sub !== 'string' || !payload.sub) throw new TokenError('token has no subject');
    return payload;
  };
}

/** Used by scripts/setup.js (and tests) to create a key pair. */
export function generateRsaKeyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}
