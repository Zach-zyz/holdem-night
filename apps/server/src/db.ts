// Storage for accounts, game history and players' recorded voices.
// With DATABASE_URL set (e.g. a free Neon Postgres for the hosted site) it uses that server;
// otherwise an embedded Postgres (PGlite) keeps the data in ./data on this computer.
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
  kind: 'postgres' | 'local';
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS games (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  room_code TEXT NOT NULL,
  mode TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  small_blind INTEGER NOT NULL,
  big_blind INTEGER NOT NULL,
  buy_in INTEGER NOT NULL,
  final_stack INTEGER NOT NULL,
  hands_played INTEGER NOT NULL,
  hands_won INTEGER NOT NULL,
  biggest_pot INTEGER NOT NULL,
  players JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS games_user ON games(user_id, ended_at DESC);
CREATE TABLE IF NOT EXISTS voices (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  data BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
`;

export async function openDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new pg.Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false },
    });
    pool.on('error', (e) => console.error('[db] connection error:', e.message)); // e.g. the server closed an idle connection
    try {
      await pool.query(SCHEMA);
    } catch (e) {
      await pool.end().catch(() => {});
      throw e;
    }
    return {
      kind: 'postgres',
      query: async (sql, params) => (await pool.query(sql, params as unknown[])).rows,
      close: () => pool.end(),
    };
  }
  const dir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  mkdirSync(dir, { recursive: true });
  const lite = new PGlite(path.join(dir, 'pg'));
  await lite.exec(SCHEMA);
  if (process.env.PUBLIC_MODE === '1') {
    console.warn('[db] DATABASE_URL is not set: accounts are kept on this server\'s disk and may be lost when it restarts.');
  }
  return {
    kind: 'local',
    query: async (sql, params) => (await lite.query(sql, params as unknown[])).rows as never,
    close: () => lite.close(),
  };
}

/** An in-memory database, for tests. */
export async function memoryDb(): Promise<Db> {
  const lite = new PGlite();
  await lite.exec(SCHEMA);
  return {
    kind: 'local',
    query: async (sql, params) => (await lite.query(sql, params as unknown[])).rows as never,
    close: () => lite.close(),
  };
}
