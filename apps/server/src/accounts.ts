// Player accounts: sign-up and log-in, game history, and recorded voices.
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** The calls a player can record, in the order they're shown. */
export const VOICE_KEYS = ['check', 'call', 'bet', 'raise', '3bet', '4bet', 'allin', 'fold'] as const;
export type VoiceKey = (typeof VOICE_KEYS)[number];
export const MAX_VOICE_BYTES = 300_000; // ~3 s of 16-bit mono WAV at 48 kHz, plenty for one call

export interface User { id: string; username: string }
/** A player's recorded calls: key → version (last change, ms), used to bust caches. */
export type VoiceSet = Partial<Record<VoiceKey, number>>;

export interface GameRecord {
  roomCode: string;
  mode: 'ai' | 'human';
  startedAt: Date;
  smallBlind: number;
  bigBlind: number;
  buyIn: number;
  finalStack: number;
  handsPlayed: number;
  handsWon: number;
  biggestPot: number;
  players: { name: string; isBot: boolean; net: number; me: boolean }[];
}

export class AuthError extends Error {}

const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function checkPassword(pw: string, stored: string) {
  const [, saltHex, keyHex] = stored.split('$');
  if (!saltHex || !keyHex) return false;
  const key = await scrypt(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return want.length === key.length && timingSafeEqual(want, key);
}

/** A WAV file, small enough for a short call. Players' recordings are turned into WAV in the browser. */
export function isWav(b: Buffer) {
  return b.length > 44 && b.length <= MAX_VOICE_BYTES && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
}

export class Accounts {
  /** Failed log-ins per username, to slow down password guessing. */
  private failures = new Map<string, { count: number; until: number }>();
  private tokenCache = new Map<string, { user: User; at: number }>();

  constructor(private db: Db) {}

  async signup(username: string, password: string): Promise<{ user: User; token: string }> {
    username = String(username ?? '').trim();
    password = String(password ?? '');
    if (!USERNAME.test(username)) throw new AuthError('Username: 3–20 letters, numbers or _');
    if (password.length < 6) throw new AuthError('Password: at least 6 characters');
    if (password.length > 200) throw new AuthError('Password is too long');
    const taken = await this.db.query('SELECT 1 FROM users WHERE username_lower = $1', [username.toLowerCase()]);
    if (taken.length) throw new AuthError('That username is taken');
    const user = { id: randomUUID(), username };
    try {
      await this.db.query('INSERT INTO users (id, username, username_lower, pass_hash) VALUES ($1, $2, $3, $4)', [
        user.id, username, username.toLowerCase(), await hashPassword(password),
      ]);
    } catch {
      throw new AuthError('That username is taken');
    }
    return { user, token: await this.newSession(user.id) };
  }

  async login(username: string, password: string): Promise<{ user: User; token: string }> {
    const lower = String(username ?? '').trim().toLowerCase();
    const f = this.failures.get(lower);
    if (f && f.count >= 8 && f.until > Date.now()) throw new AuthError('Too many tries. Wait a few minutes and try again.');
    const rows = await this.db.query<{ id: string; username: string; pass_hash: string }>(
      'SELECT id, username, pass_hash FROM users WHERE username_lower = $1', [lower],
    );
    const row = rows[0];
    if (!row || !(await checkPassword(String(password ?? ''), row.pass_hash))) {
      const n = (f && f.until > Date.now() ? f.count : 0) + 1;
      this.failures.set(lower, { count: n, until: Date.now() + 10 * 60_000 });
      throw new AuthError('Wrong username or password');
    }
    this.failures.delete(lower);
    return { user: { id: row.id, username: row.username }, token: await this.newSession(row.id) };
  }

  private async newSession(userId: string) {
    const token = randomBytes(32).toString('base64url');
    await this.db.query('INSERT INTO sessions (token_hash, user_id) VALUES ($1, $2)', [sha256(token), userId]);
    return token;
  }

  async logout(token: string) {
    this.tokenCache.delete(token);
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  }

  /** The user a session token belongs to, or null. */
  async userFor(token: unknown): Promise<User | null> {
    if (typeof token !== 'string' || !token || token.length > 100) return null;
    const hit = this.tokenCache.get(token);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.user;
    const rows = await this.db.query<{ id: string; username: string }>(
      'SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1', [sha256(token)],
    );
    const user = rows[0] ? { id: rows[0].id, username: rows[0].username } : null;
    if (user) {
      this.tokenCache.set(token, { user, at: Date.now() });
      void this.db.query('UPDATE sessions SET last_used = now() WHERE token_hash = $1', [sha256(token)]);
    } else this.tokenCache.delete(token);
    return user;
  }

  // ───────────── History ─────────────

  async recordGame(userId: string, g: GameRecord) {
    await this.db.query(
      `INSERT INTO games (user_id, room_code, mode, started_at, small_blind, big_blind, buy_in, final_stack, hands_played, hands_won, biggest_pot, players)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [userId, g.roomCode, g.mode, g.startedAt, g.smallBlind, g.bigBlind, g.buyIn, g.finalStack, g.handsPlayed, g.handsWon, g.biggestPot, JSON.stringify(g.players)],
    );
  }

  async history(userId: string, limit = 100) {
    const games = await this.db.query<Record<string, unknown>>(
      `SELECT id, room_code, mode, started_at, ended_at, small_blind, big_blind, buy_in, final_stack, hands_played, hands_won, biggest_pot, players
       FROM games WHERE user_id = $1 ORDER BY ended_at DESC LIMIT $2`, [userId, limit],
    );
    const totals = await this.db.query<Record<string, unknown>>(
      `SELECT count(*) AS games, coalesce(sum(final_stack - buy_in), 0) AS net, coalesce(sum(hands_played), 0) AS hands,
              coalesce(sum(hands_won), 0) AS won, coalesce(max(biggest_pot), 0) AS biggest,
              count(*) FILTER (WHERE final_stack > buy_in) AS winning
       FROM games WHERE user_id = $1`, [userId],
    );
    const t = totals[0] ?? {};
    return {
      totals: {
        games: Number(t.games ?? 0), net: Number(t.net ?? 0), hands: Number(t.hands ?? 0),
        handsWon: Number(t.won ?? 0), biggestPot: Number(t.biggest ?? 0), winningGames: Number(t.winning ?? 0),
      },
      games: games.map((g) => ({
        id: Number(g.id),
        roomCode: String(g.room_code),
        mode: g.mode as 'ai' | 'human',
        startedAt: new Date(g.started_at as string).getTime(),
        endedAt: new Date(g.ended_at as string).getTime(),
        smallBlind: Number(g.small_blind),
        bigBlind: Number(g.big_blind),
        buyIn: Number(g.buy_in),
        finalStack: Number(g.final_stack),
        handsPlayed: Number(g.hands_played),
        handsWon: Number(g.hands_won),
        biggestPot: Number(g.biggest_pot),
        players: (typeof g.players === 'string' ? JSON.parse(g.players) : g.players) as GameRecord['players'],
      })),
    };
  }

  // ───────────── Voices ─────────────

  async voices(userId: string): Promise<VoiceSet> {
    const rows = await this.db.query<{ key: VoiceKey; updated_at: string }>('SELECT key, updated_at FROM voices WHERE user_id = $1', [userId]);
    const out: VoiceSet = {};
    for (const r of rows) out[r.key] = new Date(r.updated_at).getTime();
    return out;
  }

  async voice(userId: string, key: string): Promise<Buffer | null> {
    const rows = await this.db.query<{ data: Uint8Array }>('SELECT data FROM voices WHERE user_id = $1 AND key = $2', [userId, key]);
    return rows[0] ? Buffer.from(rows[0].data) : null;
  }

  async saveVoice(userId: string, key: string, data: Buffer) {
    if (!(VOICE_KEYS as readonly string[]).includes(key)) throw new AuthError('Unknown call');
    if (!isWav(data)) throw new AuthError('Recording must be a short WAV clip');
    await this.db.query(
      `INSERT INTO voices (user_id, key, data, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id, key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [userId, key, data],
    );
  }

  async deleteVoice(userId: string, key: string) {
    await this.db.query('DELETE FROM voices WHERE user_id = $1 AND key = $2', [userId, key]);
  }
}
