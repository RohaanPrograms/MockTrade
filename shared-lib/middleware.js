/**
 * Express middleware shared by every service. Written as plain (req, res, next) functions so
 * shared-lib needs no dependencies of its own.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

/** Throw this from a route handler to send `{ error: { code, message } }` with an HTTP status. */
export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendError(res, status, code, message, details) {
  res.status(status).json({ error: { code, message, ...(details === undefined ? {} : { details }) } });
}

/**
 * CORS: browsers may call a service only from the consumer's address (PR2 Section 9.2).
 * allowedOrigins is "*" (local development) or a comma-separated list of origins.
 */
export function cors(allowedOrigins = '*') {
  const list = allowedOrigins === '*' ? '*' : String(allowedOrigins).split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (list === '*' || list.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', list === '*' ? '*' : origin);
      if (list !== '*') res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };
}

/** auth-middleware requireUser(): rejects a request with no valid token, otherwise sets req.user (ASR5). */
export function requireUser(verifyToken) {
  return (req, res, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
    if (!match) return sendError(res, 401, 'UNAUTHENTICATED', 'You need to log in first.');
    try {
      const claims = verifyToken(match[1]);
      req.user = { id: claims.sub, username: claims.username, displayName: claims.name };
      req.token = match[1];
      next();
    } catch (err) {
      sendError(res, 401, 'INVALID_TOKEN', `Your session is not valid (${err.message}). Please log in again.`);
    }
  };
}

const digest = (value) => createHash('sha256').update(String(value)).digest();

/** Protects registry writes and internal routes: the caller must send the shared service key (REG-QR2). */
export function requireServiceKey(serviceKey) {
  const expected = digest(serviceKey || '');
  return (req, res, next) => {
    const given = req.headers['x-service-key'];
    if (!serviceKey || typeof given !== 'string' || !timingSafeEqual(digest(given), expected)) {
      return sendError(res, 401, 'INVALID_SERVICE_KEY', 'This route is only for MockTrade services.');
    }
    next();
  };
}

/** Logs each request with its status and duration. `skip(req)` silences noisy routes such as heartbeats. */
export function requestLogger(logger, skip = () => false) {
  return (req, res, next) => {
    if (skip(req)) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      logger.info(`${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms.toFixed(0)} ms)`);
    });
    next();
  };
}

export function notFound(req, res) {
  sendError(res, 404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`);
}

export function errorHandler(logger) {
  // Express recognises error handlers by their four parameters.
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (res.headersSent) return;
    if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message, err.details);
    if (err.type === 'entity.parse.failed') return sendError(res, 400, 'INVALID_JSON', 'The request body is not valid JSON.');
    if (err.type === 'entity.too.large') return sendError(res, 413, 'BODY_TOO_LARGE', 'The request body is too large.');
    logger.error(`Unhandled error on ${req.method} ${req.originalUrl}: ${err.stack || err}`);
    sendError(res, 500, 'INTERNAL_ERROR', 'Something went wrong on our side. Please try again.');
  };
}
