import { io } from 'socket.io-client';
import type { Action, Difficulty, GameFormat, HandReview } from '@poker/engine';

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
  createRoom: (o: { name: string; mode: 'ai' | 'human'; bots?: number; difficulty?: Difficulty; reasoningLang?: ReasoningLang; claudeModel?: string; botModels?: string[]; format?: GameFormat } & Partial<Stakes>) =>
    call('createRoom', o),
  updateSettings: (s: Partial<Stakes> & { format?: GameFormat }) => call('updateSettings', s),
  runChoice: (twice: boolean) => call('runChoice', { twice }),
  voteEnd: (want: boolean) => call('voteEnd', { want }),
  joinRoom: (o: { code: string; name?: string; playerId?: string }) => call('joinRoom', o),
  addBot: (difficulty: Difficulty, model?: string) => call('addBot', { difficulty, model }),
  removeSeat: (seat: number) => call('removeSeat', { seat }),
  startGame: () => call('startGame'),
  act: (a: Action) => call('action', a),
  rebuy: (amount: number) => call('rebuy', { amount }),
  handReview: (handNumber: number) => call('handReview', { handNumber }),
  nextHand: () => call('nextHand'),
  setReasoningLang: (lang: ReasoningLang) => call('setReasoningLang', { lang }),
  setClaudeModel: (model: string) => call('setClaudeModel', { model }),
  setBotModel: (botId: string, model: string) => call('setBotModel', { botId, model }),
  pause: (paused: boolean) => call('pause', { paused }),
  setAssist: (on: boolean) => call('setAssist', { on }),
  setAssistMode: (mode: 'before' | 'after') => call('setAssistMode', { mode }),
  askCoach: (question?: string) => call('askCoach', { question }),
  setCoachModel: (model: string) => call('setCoachModel', { model }),
  leave: () => call('leaveRoom'),
};

export type ReasoningLang = 'en' | 'zh';
const LANG_KEY = 'poker.reasoningLang';
/** The player's preferred language for Claude's reasoning, remembered between games. */
export const reasoningLangPref = {
  get: (): ReasoningLang => (localStorage.getItem(LANG_KEY) === 'zh' ? 'zh' : 'en'),
  set: (l: ReasoningLang) => localStorage.setItem(LANG_KEY, l),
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
