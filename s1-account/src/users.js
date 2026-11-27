/**
 * User repository. Only S1 connects to the accounts database (connector C4); other services know
 * a user only by the ID inside their signed token (S1-FR5).
 */
export async function migrate(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id            UUID PRIMARY KEY,
      username      TEXT NOT NULL UNIQUE,
      display_name  TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
}

const toUser = (row) =>
  row && {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    createdAt: new Date(row.created_at).toISOString(),
  };

export function createPgUserRepository(db) {
  return {
    /** Returns the new user, or null if the username is taken. */
    async create({ id, username, displayName, passwordHash }) {
      try {
        const { rows } = await db.query(
          'INSERT INTO users (id, username, display_name, password_hash) VALUES ($1, $2, $3, $4) RETURNING *',
          [id, username, displayName, passwordHash],
        );
        return toUser(rows[0]);
      } catch (err) {
        if (err.code === '23505') return null; // unique_violation on username
        throw err;
      }
    },
    async findByUsername(username) {
      const { rows } = await db.query('SELECT * FROM users WHERE username = $1', [username]);
      return toUser(rows[0]) ?? null;
    },
    async findById(id) {
      const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
      return toUser(rows[0]) ?? null;
    },
  };
}

/** Same interface, kept in memory: used by the unit tests. */
export function createMemoryUserRepository() {
  const byId = new Map();
  return {
    async create(user) {
      if ([...byId.values()].some((u) => u.username === user.username)) return null;
      const stored = { ...user, createdAt: new Date().toISOString() };
      byId.set(user.id, stored);
      return { ...stored };
    },
    async findByUsername(username) {
      const user = [...byId.values()].find((u) => u.username === username);
      return user ? { ...user } : null;
    },
    async findById(id) {
      return byId.has(id) ? { ...byId.get(id) } : null;
    },
  };
}
