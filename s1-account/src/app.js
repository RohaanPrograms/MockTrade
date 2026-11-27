import express from 'express';
import { randomUUID } from 'node:crypto';
import { ApiError, applyCommonMiddleware, finishApp, requireUser } from '@mocktrade/shared-lib';
import { burnPasswordCheck, hashPassword, verifyPassword } from './passwords.js';
import { createLoginLimiter } from './loginLimiter.js';

/**
 * S1 User Account Service (PR2 Section 5.2):
 *   POST /auth/register   create an account (S1-FR1) and log in
 *   POST /auth/login      check credentials (S1-FR2, FR3) and issue a signed, expiring token (S1-FR6)
 *   POST /auth/logout     end the session (S1-FR4)
 *   GET  /auth/me         the logged-in user (S1-FR5: the ID other services reference)
 *
 * S1 depends on no other service, so it keeps authenticating users when others fail (S1-QR3).
 */
const USERNAME = /^[a-zA-Z0-9_.-]{3,30}$/;

const publicUser = (user) => ({ id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt });

export function createAccountApp({ users, signToken, verifyToken, logger, allowedOrigins = '*', health = async () => ({}), loginLimiter = createLoginLimiter() }) {
  const app = express();
  applyCommonMiddleware(app, express, { logger, allowedOrigins });
  const authenticated = requireUser(verifyToken);

  const issue = (user) => {
    const { token, expiresAt } = signToken({ sub: user.id, username: user.username, name: user.displayName });
    return { token, expiresAt, user: publicUser(user) };
  };

  app.get('/health', async (req, res) => {
    res.json({ status: 'ok', service: 'account-service', ...(await health()) });
  });

  app.post('/auth/register', async (req, res) => {
    const { username, password, displayName } = req.body ?? {};
    if (typeof username !== 'string' || !USERNAME.test(username)) {
      throw new ApiError(400, 'INVALID_USERNAME', 'Choose a username of 3 to 30 letters, digits, dots, dashes or underscores.');
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new ApiError(400, 'WEAK_PASSWORD', 'Choose a password of at least 8 characters.');
    }
    if (displayName !== undefined && (typeof displayName !== 'string' || displayName.trim().length > 60)) {
      throw new ApiError(400, 'INVALID_NAME', 'Your name can be at most 60 characters.');
    }

    const user = await users.create({
      id: randomUUID(),
      username: username.toLowerCase(),
      displayName: displayName?.trim() || username,
      passwordHash: await hashPassword(password),
    });
    if (!user) throw new ApiError(409, 'USERNAME_TAKEN', 'That username is already taken.');
    logger.info(`New account: ${user.username} (${user.id})`);
    res.status(201).json(issue(user));
  });

  app.post('/auth/login', async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      throw new ApiError(400, 'MISSING_CREDENTIALS', 'Enter your username and password.');
    }
    const key = username.toLowerCase();
    const wait = loginLimiter.retryAfterSeconds(key);
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS', `Too many failed attempts. Try again in ${wait} s.`);
    }

    const user = await users.findByUsername(key);
    const valid = user ? await verifyPassword(password, user.passwordHash) : await burnPasswordCheck(password);
    if (!valid) {
      loginLimiter.recordFailure(key);
      // Same message whether the username or the password was wrong (S1-FR3).
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
    }
    loginLimiter.reset(key);
    res.json(issue(user));
  });

  // Tokens are stateless: logging out means the browser discards its token. A copied token keeps
  // working until it expires (1 h), a known limit accepted in PR2 Section 9.5.
  app.post('/auth/logout', authenticated, (req, res) => {
    res.json({ message: 'Logged out. Your session token has been discarded by this browser.' });
  });

  app.get('/auth/me', authenticated, async (req, res) => {
    const user = await users.findById(req.user.id);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'This account no longer exists.');
    res.json({ user: publicUser(user) });
  });

  finishApp(app, logger);
  return app;
}
