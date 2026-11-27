// Registry URLs come from /config.js (written by server.js), with local defaults for development.
const defaults = { registries: ['http://localhost:4000', 'http://localhost:4001'], lookupTimeoutMs: 2000 };

export const config = { ...defaults, ...(window.MOCKTRADE_CONFIG || {}) };

/** The services this consumer has pages for. Any other registered service gets a generic page. */
export const SERVICES = {
  'account-service': { id: 'S1', label: 'User Account Service', short: 'Account', page: '/login' },
  'stock-service': { id: 'S2', label: 'Stock Information Service', short: 'Stocks', page: '/stocks' },
  'trading-service': { id: 'S3', label: 'Trading Service', short: 'Trade', page: '/trade' },
  'portfolio-service': { id: 'S4', label: 'Portfolio Service', short: 'Portfolio', page: '/portfolio' },
  'analytics-service': { id: 'S5', label: 'Performance Analytics Service', short: 'Analytics', page: '/analytics' },
};

export const serviceLabel = (name) => SERVICES[name]?.label ?? name;
