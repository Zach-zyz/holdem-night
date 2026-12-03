// The logged-in account (if any): token in localStorage, user and recorded calls kept in a tiny store.
import { useSyncExternalStore } from 'react';
import { socket } from './socket';

export interface User { id: string; username: string }
export type VoiceSet = Record<string, number>;

export interface HistoryGame {
  id: number;
  roomCode: string;
  mode: 'ai' | 'human';
  startedAt: number;
  endedAt: number;
  smallBlind: number;
  bigBlind: number;
  buyIn: number;
  finalStack: number;
  handsPlayed: number;
  handsWon: number;
  biggestPot: number;
  players: { name: string; isBot: boolean; net: number; me: boolean }[];
}
export interface History {
  totals: { games: number; net: number; hands: number; handsWon: number; biggestPot: number; winningGames: number };
  games: HistoryGame[];
}

/** The calls a player can record, with what to say. */
export const VOICE_CALLS: { key: string; label: string; say: string }[] = [
  { key: 'check', label: 'Check', say: '“Check”' },
  { key: 'call', label: 'Call', say: '“Call”' },
  { key: 'bet', label: 'Bet', say: '“Bet”' },
  { key: 'raise', label: 'Raise', say: '“Raise”' },
  { key: '3bet', label: '3-Bet', say: '“Three-bet”' },
  { key: '4bet', label: '4-Bet+', say: '“Four-bet” (also used for 5-bets)' },
  { key: 'allin', label: 'All-in', say: '“All in!”' },
  { key: 'fold', label: 'Fold', say: '“Fold”' },
];

const TOKEN_KEY = 'poker.authToken';

interface State { user: User | null; voices: VoiceSet; ready: boolean }
let state: State = { user: null, voices: {}, ready: !localStorage.getItem(TOKEN_KEY) };
const listeners = new Set<() => void>();
const set = (s: Partial<State>) => { state = { ...state, ...s }; listeners.forEach((l) => l()); };

export function useAccount() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}

const token = () => localStorage.getItem(TOKEN_KEY);

async function request<T>(method: string, url: string, body?: BodyInit | object, raw = false): Promise<T> {
  const headers: Record<string, string> = {};
  const t = token();
  if (t) headers.Authorization = `Bearer ${t}`;
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (raw) { payload = body as BodyInit; headers['Content-Type'] = 'audio/wav'; }
    else { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  }
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: payload });
  } catch {
    throw new Error('Could not reach the server');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && t) signedOut();
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

/** Tell the game connection who is playing, so the table can save history and play our calls. */
export function authSocket(): Promise<void> {
  return new Promise((resolve) => {
    socket.timeout(8000).emit('auth', { token: token() }, () => resolve());
  });
}

function signedIn(t: string, user: User, voices: VoiceSet = {}) {
  localStorage.setItem(TOKEN_KEY, t);
  set({ user, voices, ready: true });
  void authSocket();
}

function signedOut() {
  localStorage.removeItem(TOKEN_KEY);
  set({ user: null, voices: {}, ready: true });
  void authSocket();
}

export const account = {
  async signup(username: string, password: string) {
    const r = await request<{ user: User; token: string }>('POST', '/api/auth/signup', { username, password });
    signedIn(r.token, r.user);
  },
  async login(username: string, password: string) {
    const r = await request<{ user: User; token: string }>('POST', '/api/auth/login', { username, password });
    signedIn(r.token, r.user);
    await account.refresh();
  },
  async logout() {
    await request('POST', '/api/auth/logout').catch(() => {});
    signedOut();
  },
  /** Load the account behind a saved token (on start-up). */
  async refresh() {
    if (!token()) { set({ ready: true }); return; }
    try {
      const r = await request<{ user: User; voices: VoiceSet }>('GET', '/api/me');
      set({ user: r.user, voices: r.voices, ready: true });
    } catch {
      set({ ready: true });
    }
  },
  history: () => request<History>('GET', '/api/me/history'),
  async saveVoice(key: string, wav: Blob) {
    const r = await request<{ voices: VoiceSet }>('PUT', `/api/me/voices/${key}`, wav, true);
    set({ voices: r.voices });
  },
  async deleteVoice(key: string) {
    const r = await request<{ voices: VoiceSet }>('DELETE', `/api/me/voices/${key}`);
    set({ voices: r.voices });
  },
};

void account.refresh();
