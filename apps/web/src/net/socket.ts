import { io } from 'socket.io-client';
import type { Action, Difficulty, HandReview } from '@poker/engine';

export const socket = io({ autoConnect: true, transports: ['websocket', 'polling'] });

export interface Stakes {
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
}

export interface AckRes {
  ok: boolean;
  error?: string;
  code?: string;
  playerId?: string;
  review?: HandReview;
}

function call(event: string, payload: unknown = {}): Promise<AckRes> {
  return new Promise((resolve) => {
    socket.timeout(8000).emit(event, payload, (err: Error | null, res: AckRes) => {
      resolve(err ? { ok: false, error: 'Server did not respond. Check your connection.' } : res);
    });
  });
}

export const api = {
  createRoom: (o: { name: string; mode: 'ai' | 'human'; bots?: number; difficulty?: Difficulty } & Partial<Stakes>) =>
    call('createRoom', o),
  updateSettings: (s: Stakes) => call('updateSettings', s),
  voteEnd: (want: boolean) => call('voteEnd', { want }),
  joinRoom: (o: { code: string; name?: string; playerId?: string }) => call('joinRoom', o),
  addBot: (difficulty: Difficulty) => call('addBot', { difficulty }),
  removeSeat: (seat: number) => call('removeSeat', { seat }),
  startGame: () => call('startGame'),
  act: (a: Action) => call('action', a),
  rebuy: (amount: number) => call('rebuy', { amount }),
  handReview: (handNumber: number) => call('handReview', { handNumber }),
  leave: () => call('leaveRoom'),
};

const SESSION_KEY = 'poker.session';
export interface Session { code: string; playerId: string }
export const session = {
  get(): Session | null {
    try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
  },
  set(s: Session) { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); },
  clear() { sessionStorage.removeItem(SESSION_KEY); },
};
