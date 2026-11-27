// Default settings for `npm run dev` (Vite). In production, server.js answers /config.js itself
// with the registry URLs from its environment, so this file is only a fallback.
window.MOCKTRADE_CONFIG = window.MOCKTRADE_CONFIG || {
  registries: ['http://localhost:4000', 'http://localhost:4001'],
  lookupTimeoutMs: 2000,
};
