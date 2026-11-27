/** Minimal logger: timestamp, level and component name on every line (what Code Engine logs show). */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(name, level = process.env.LOG_LEVEL || 'info') {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (lvl, parts) => {
    if (LEVELS[lvl] < threshold) return;
    const line = `${new Date().toISOString()} ${lvl.toUpperCase().padEnd(5)} [${name}] ${parts.join(' ')}`;
    if (lvl === 'error' || lvl === 'warn') console.error(line);
    else console.log(line);
  };
  return {
    debug: (...parts) => write('debug', parts),
    info: (...parts) => write('info', parts),
    warn: (...parts) => write('warn', parts),
    error: (...parts) => write('error', parts),
  };
}

/** A logger that discards everything (for tests). */
export const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
