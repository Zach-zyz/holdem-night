import { randomInt, randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { HoldemGame, buildView, claudeModel, DEFAULT_CLAUDE_MODEL, judgePreflop, preflopAdvice, type Action, type AssistResult, type AssistView, type CoachMessage, type CoachView, type PreflopAdvice, type Difficulty, type HandReview, type SummaryRow, type TableView, type GameFormat } from '@poker/engine';
import { bots, llmAvailable } from './bots';
import { positionNames } from './bots/prompt';
import { COACH_MAX_QUESTIONS, coachAsker, coachDailyLimit, coachSpot, coachUsed, consult, countCoachUse, preflopActions, type CoachSpot } from './coach';
import type { OpponentProfile, ReasoningLang } from './bots/types';
import { nextTilt, randomPersona, reveal, type Persona } from './bots/persona';
import { claudeRebuy, ruleRebuy, type RebuyDecision } from './bots/rebuy';
import { newPlayerStats, type PlayerStats } from './bots/stats';
import type { GameRecord, VoiceSet } from './accounts';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
const BOT_NAMES = ['Ava', 'Leo', 'Maya', 'Kai', 'Zoe', 'Finn', 'Ivy', 'Max', 'Nora', 'Theo', 'Luna', 'Jack'];
const MAX_SEATS = 9;
const TURN_SECONDS = 30;
const RECONNECT_GRACE_MS = 60_000;
const MAX_STACK = 10_000_000;
const MAX_LOGS = 100;
/** With friends: once someone is ready for the next hand, the others get this long to join in. */
const NEXT_HAND_GRACE_MS = 15_000;
/** How long players get to choose between running an all-in once or twice. */
const RUN_CHOICE_MS = 15_000;
const newStats = () => ({ hands: 0, decisions: 0, voluntary: 0, aggressive: 0, vpipHands: 0, calls: 0 });

const rng = () => randomInt(0, 2 ** 32) / 2 ** 32;
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

interface Member {
  id: string; // also the private session token
  name: string;
  socketId: string | null;
  isBot: boolean;
  difficulty?: Difficulty;
  /** A Claude bot's own model; unset means the room's model. */
  model?: string;
  connected: boolean;
  chat: string | null;
  stats: { hands: number; decisions: number; voluntary: number; aggressive: number; vpipHands: number; calls: number };
  disconnectTimer?: NodeJS.Timeout;
  /** A bot's playing style (kept secret until the game ends) and its mood. */
  persona?: Persona;
  tilt?: number;
  tiltNote?: string;
  tiltEvents?: number;
  /** Claude's reasoning about its last rebuy, added to the next hand's review. */
  rebuyThought?: string;
  /** Table stats everyone can read (a "HUD"). */
  hud?: PlayerStats;
  /** A Claude bot's private notebook: notes on other players, by their id (newest last). */
  notes?: Map<string, string[]>;
  /** Set when the player is logged in to an account. */
  account?: MemberAccount;
  /** Game assist is on: study help and no turn clock (only while they're the only human seated). */
  assist?: boolean;
  /** Show the preflop chart before acting (default), or only after. */
  assistMode?: 'before' | 'after';
  /** The last preflop decision checked against the chart. */
  assistLast?: AssistResult;
  /** Preflop decisions checked against a chart this game, and the leaks found. */
  assistReport?: { decisions: number; inLine: number; leaks: Map<string, number> };
  /** The Claude model this player's coach uses (default: the table's Claude model). */
  coachModel?: string;
  /** The coach's conversation about one decision. */
  coach?: { key: string; street: string; spot: CoachSpot; messages: CoachMessage[]; status: 'thinking' | 'ready' | 'error'; error?: string; asked: number };
}

export interface MemberAccount {
  userId: string;
  /** The calls they recorded themselves. */
  voice: VoiceSet;
}

/** Per-player money record for the end-of-game summary (kept after a player leaves). */
interface Ledger {
  id: string;
  name: string;
  isBot: boolean;
  buyIn: number;
  finalStack: number | null; // set when the player leaves
  handsWon: number;
  biggestPot: number;
  handsPlayed: number;
  userId?: string;
  /** Saved to the player's history already. */
  recorded?: boolean;
  /** Knockout: finishing place once out. */
  place?: number;
}

export interface Settings {
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  /** Language Claude writes its hand notes in. */
  reasoningLang: ReasoningLang;
  /** Model the Claude bots use. */
  claudeModel: string;
  /** Cash table or knockout. */
  format: GameFormat;
}

/** The server's default model: LLM_MODEL if it names one of the choices, else Sonnet. */
export const defaultClaudeModel = () => claudeModel(process.env.LLM_MODEL) ?? DEFAULT_CLAUDE_MODEL;

export interface CreateOptions extends Partial<Settings> {
  name: string;
  mode: 'ai' | 'human';
  bots?: number;
  difficulty?: Difficulty;
  /** A Claude model for each bot in an AI game, in seat order; missing ones use claudeModel. */
  botModels?: (string | undefined)[];
}

export function validateSettings(s: Partial<Settings>): Settings {
  const startingStack = Math.round(Number(s.startingStack) || 1000);
  const bigBlind = Math.round(Number(s.bigBlind) || Math.max(2, Math.round(startingStack / 50)));
  const smallBlind = Math.round(Number(s.smallBlind) || Math.max(1, Math.floor(bigBlind / 2)));
  if (startingStack < 10 || startingStack > MAX_STACK) throw new Error(`Starting chips must be between 10 and ${MAX_STACK.toLocaleString()}`);
  if (smallBlind < 1) throw new Error('Small blind must be at least 1');
  if (bigBlind < smallBlind) throw new Error('Big blind must be at least the small blind');
  if (bigBlind * 2 > startingStack) throw new Error('Starting chips must be at least 2 big blinds');
  const reasoningLang: ReasoningLang = s.reasoningLang === 'zh' ? 'zh' : 'en';
  const format: GameFormat = s.format === 'knockout' ? 'knockout' : 'cash';
  return { startingStack, smallBlind, bigBlind, reasoningLang, claudeModel: claudeModel(s.claudeModel) ?? defaultClaudeModel(), format };
}

/**
 * How long a bot "thinks" before acting, in ms. Easy spots are quick; facing big bets,
 * all-ins and late streets take longer, and now and then a bot goes into the tank.
 */
function thinkTime(game: HoldemGame, seat: number, action: Action): number {
  const p = game.seats[seat]!;
  const legal = game.legalActions(seat);
  const toCall = legal?.callAmount ?? 0;
  const pot = game.pot + game.seats.reduce((a, s) => a + (s?.bet ?? 0), 0);
  const street = ['preflop', 'flop', 'turn', 'river'].indexOf(game.phase);
  const allIn = (action.type === 'raise' && (action.amount ?? 0) >= (legal?.maxRaiseTo ?? Infinity)) ||
    (action.type === 'call' && toCall >= p.stack);

  // Snap folds of junk preflop and easy checks.
  if (street === 0 && action.type === 'fold' && toCall <= game.config.bigBlind * 3) return rand(700, 1500);
  let t = rand(900, 1800) + street * 300;
  if (action.type === 'check') t = rand(800, 1600) + street * 200;
  if (toCall > 0) t += rand(600, 1500);
  if (toCall > pot * 0.5) t += rand(800, 2200);
  if (toCall >= p.stack * 0.4) t += rand(1500, 3500);
  if (action.type === 'raise') t += rand(500, 1500);
  if (allIn) t += rand(1500, 3500);
  if (Math.random() < 0.07) t += rand(2500, 5500); // the tank
  return Math.min(t, 12_000);
}

export class Room {
  code: string;
  mode: 'ai' | 'human';
  hostId: string;
  game: HoldemGame;
  members = new Map<string, Member>();
  ledger = new Map<string, Ledger>();
  started = false;
  ended = false;
  summary: SummaryRow[] | null = null;
  settings: Settings;
  endVotes = new Set<string>();
  /** Players who clicked "Next hand" after the last hand finished. */
  nextReady = new Set<string>();
  nextDeadline: number | null = null;
  turnDeadline: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private version = 0;
  private actionCount = 0;
  private turnKey = '';
  private countedHand = 0;
  /** Finished hands (with any Claude reasoning), by hand number. */
  private logs = new Map<number, HandReview>();
  /** The hand being played. Its Claude thoughts never leave the server until it's finished. */
  private current: HandReview | null = null;
  lastActivity = Date.now();
  /** After an all-in: once or twice. */
  private runChoice: { hand: number; voters: string[]; votes: Map<string, 'once' | 'twice'>; deadline: number; decided: 'once' | 'twice' | null; decidedAt?: number } | null = null;
  /** Bots deciding how much to rebuy; the next hand waits for them. */
  private rebuying = new Set<string>();
  private events: { id: number; text: string; at: number }[] = [];
  private eventId = 0;

  constructor(private io: Server, code: string, opts: CreateOptions, hostId: string) {
    this.code = code;
    this.mode = opts.mode;
    this.hostId = hostId;
    this.settings = validateSettings(opts);
    this.game = new HoldemGame({ smallBlind: this.settings.smallBlind, bigBlind: this.settings.bigBlind, maxSeats: MAX_SEATS });
  }

  // ───────────── Membership ─────────────

  private seatMember(m: Member) {
    const seat = this.game.emptySeat();
    if (seat === -1) throw new Error('Table is full');
    this.members.set(m.id, m);
    this.game.sit(seat, m.id, m.name, this.settings.startingStack);
    this.ledger.set(m.id, {
      id: m.id, name: m.name, isBot: m.isBot, buyIn: this.settings.startingStack, finalStack: null, handsWon: 0, biggestPot: 0,
      handsPlayed: 0, userId: m.account?.userId,
    });
  }

  addHuman(name: string, socketId: string, id: string = randomUUID(), account?: MemberAccount): Member {
    if (this.ended) throw new Error('This game has ended');
    if (this.started && this.mode === 'ai') throw new Error('Game already started');
    const m: Member = { id, name: cleanName(name), socketId, isBot: false, connected: true, chat: null, stats: newStats(), account };
    this.seatMember(m);
    // With another person at the table, the game assist is off for everyone.
    if (!this.assistAllowed()) for (const o of this.members.values()) o.assist = false;
    return m;
  }

  // ───────────── Game assist ─────────────

  /** The assist is only for practice: when exactly one human is seated, the rest are bots. */
  assistAllowed() {
    return [...this.members.values()].filter((m) => !m.isBot).length === 1;
  }

  setAssist(id: string, on: boolean) {
    const m = this.members.get(id);
    if (!m || m.isBot) throw new Error('Not seated');
    if (on && !this.assistAllowed()) throw new Error('Game assist is only available when you are the only player at the table');
    m.assist = on;
    this.schedule(); // the turn clock stops (or starts afresh)
  }

  setAssistMode(id: string, mode: 'before' | 'after') {
    const m = this.members.get(id);
    if (!m || m.isBot) throw new Error('Not seated');
    m.assistMode = mode;
    this.broadcast();
  }

  /** The preflop chart's play for this seat, when it's their turn before the flop. */
  private preflopAdviceFor(seat: number): PreflopAdvice | null {
    const g = this.game;
    const log = this.current;
    const p = g.seats[seat];
    if (!log || !p || g.phase !== 'preflop' || g.toAct !== seat || p.hole.length < 2 || log.handNumber !== g.handNumber) return null;
    const actions = preflopActions(log, g.config.bigBlind);
    try {
      return preflopAdvice({
        hero: seat,
        hole: p.hole,
        fromButton: log.players.map((x) => x.seat),
        actions,
        stacks: Object.fromEntries(log.players.map((x) => [x.seat, x.startStack])),
        bigBlind: g.config.bigBlind,
      });
    } catch {
      return null;
    }
  }

  /** The decision in front of this player right now, if it's their turn. */
  private decisionKey(seat: number): string | null {
    const g = this.game;
    return seat >= 0 && g.toAct === seat && g.legalActions(seat) ? `${g.handNumber}:${this.actionCount}` : null;
  }

  /** Why this player can't ask the coach, or null if they can. */
  private coachBlocked(m: Member): string | null {
    if (!m.assist || !this.assistAllowed()) return 'Turn on the game assist to use the coach.';
    if (process.env.PUBLIC_MODE === '1') {
      if (!m.account) return 'Log in to use the coach.';
      if (coachUsed(m.account.userId) >= coachDailyLimit()) return `You've used today's ${coachDailyLimit()} coach answers. Back tomorrow!`;
    }
    return null;
  }

  /**
   * Ask the coach about your decision (no question), or a follow-up question about the last answer.
   * The answer arrives with a later broadcast.
   */
  askCoach(id: string, question?: string) {
    const m = this.members.get(id);
    if (!m || m.isBot) throw new Error('Not seated');
    const blocked = this.coachBlocked(m);
    if (blocked) throw new Error(blocked);
    const q = question?.trim().slice(0, 500) || null;
    let session = m.coach;
    if (!q) {
      const seat = this.game.seatOf(id);
      const key = this.decisionKey(seat);
      if (!key) throw new Error('The coach answers when it’s your turn to act.');
      if (session && session.key === key && session.status !== 'error') return; // same spot: keep the answer we have
      const log = this.current;
      const spot = log ? coachSpot(this.game, seat, log, (pid) => this.members.get(pid)?.hud, (pid) => this.showdownsOf(pid)) : null;
      if (!spot) throw new Error('Nothing to ask about yet.');
      session = m.coach = { key, street: this.game.phase, spot, messages: [], status: 'thinking', asked: 0 };
    } else {
      if (!session || !session.messages.some((x) => x.from === 'coach')) throw new Error('Ask the coach about your hand first.');
      if (session.status === 'thinking') throw new Error('The coach is still answering.');
      if (session.asked >= COACH_MAX_QUESTIONS) throw new Error(`That's ${COACH_MAX_QUESTIONS} questions on this decision. Ask again on your next one.`);
      session.asked++;
      session.messages.push({ from: 'you', text: q });
      session.status = 'thinking';
    }
    const ask = coachAsker(session.spot, m.coachModel ?? this.settings.claudeModel);
    if ('unavailable' in ask) {
      session.status = 'error';
      session.error = ask.unavailable;
      this.broadcast();
      return;
    }
    const s = session;
    const history = q ? s.messages.slice(0, -1) : [];
    if (m.account && process.env.PUBLIC_MODE === '1') countCoachUse(m.account.userId);
    this.broadcast();
    consult(s.spot, history, q, this.settings.reasoningLang, ask)
      .then((msg) => {
        s.messages.push(msg);
        s.status = 'ready';
        s.error = undefined;
      })
      .catch((err) => {
        console.warn('[coach]', (err as Error).message);
        s.status = 'error';
        s.error = /timed out/i.test((err as Error).message) ? 'The coach took too long. Try again.' : 'The coach couldn’t answer. Try again.';
        if (q) s.asked--; // a failed question doesn't count
      })
      .finally(() => {
        if (m.coach === s && !this.closed) this.broadcast();
      });
  }

  /** The last few hands a player showed down this game, as everyone at the table saw them. */
  private showdownsOf(id: string): string[] {
    const out: string[] = [];
    for (const log of [...this.logs.values()].reverse()) {
      const seat = log.players.find((p) => p.id === id)?.seat;
      const shown = seat === undefined ? null : log.shown.find((x) => x.seat === seat);
      if (!shown) continue;
      out.push(`hand #${log.handNumber}: ${shown.hole.join(' ')} (${shown.handName}) on ${log.board.join(' ')}`);
      if (out.length >= 3) break;
    }
    return out;
  }

  private coachView(m: Member | undefined, seat: number): CoachView {
    const c = m?.coach;
    const blocked = m ? this.coachBlocked(m) : 'Not seated';
    const key = this.decisionKey(seat);
    return {
      available: !blocked,
      reason: blocked ?? undefined,
      current: !!c && c.key === key,
      status: c ? c.status : 'idle',
      error: c?.error,
      messages: c?.messages ?? [],
      questionsLeft: c ? COACH_MAX_QUESTIONS - c.asked : COACH_MAX_QUESTIONS,
      street: c?.street,
      model: m?.coachModel ?? this.settings.claudeModel,
    };
  }

  private assistView(id: string | undefined): AssistView {
    const m = id ? this.members.get(id) : undefined;
    const on = !!(m?.assist && this.assistAllowed());
    const mode = m?.assistMode ?? 'before';
    const seat = id ? this.game.seatOf(id) : -1;
    const r = m?.assistReport;
    const last = m?.assistLast && m.assistLast.handNumber === this.game.handNumber ? m.assistLast : null;
    return {
      available: this.assistAllowed(),
      on,
      mode,
      preflop: on && mode === 'before' && seat >= 0 ? this.preflopAdviceFor(seat) : null,
      last: on ? last : null,
      coach: this.coachView(m, seat),
      report: {
        decisions: r?.decisions ?? 0,
        inLine: r?.inLine ?? 0,
        leaks: r ? [...r.leaks].sort((a, b) => b[1] - a[1]).map(([text, count]) => ({ text, count })) : [],
      },
    };
  }

  addBot(difficulty: Difficulty, model?: string) {
    if (difficulty === 'llm' && !llmAvailable()) throw new Error('Claude bot is not configured on this server');
    const used = new Set([...this.ledger.values()].map((m) => m.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool[randomInt(0, pool.length)] ?? `Bot ${this.members.size + 1}`;
    const taken = [...this.members.values()].flatMap((m) => (m.persona ? [m.persona.archetype] : []));
    this.seatMember({
      id: randomUUID(), name, socketId: null, isBot: true, difficulty, connected: true, chat: null, stats: newStats(),
      persona: randomPersona(Math.random, taken), tilt: 0, tiltEvents: 0,
      model: difficulty === 'llm' ? claudeModel(model) ?? undefined : undefined,
    });
  }

  /** The model a Claude bot plays with. */
  modelOf(m: Member) {
    return m.model ?? this.settings.claudeModel;
  }

  removeSeat(seat: number) {
    const s = this.game.seats[seat];
    if (!s) return;
    this.game.stand(seat);
    this.members.delete(s.id);
    this.ledger.delete(s.id); // before the game starts, a removed player leaves no record
  }

  updateSettings(s: Partial<Settings>) {
    if (this.started) throw new Error('Game already started');
    this.settings = validateSettings({ ...this.settings, ...s });
    this.game.setBlinds(this.settings.smallBlind, this.settings.bigBlind);
    for (const seat of this.game.seats) {
      if (!seat) continue;
      seat.stack = this.settings.startingStack;
      const l = this.ledger.get(seat.id);
      if (l) l.buyIn = this.settings.startingStack;
    }
  }

  /** Claude's reasoning language can be changed at any time; it applies from the next decision. */
  setReasoningLang(lang: string) {
    this.settings = { ...this.settings, reasoningLang: lang === 'zh' ? 'zh' : 'en' };
    this.broadcast();
  }

  /** The Claude bots' model can be changed at any time too; it applies from the next decision. */
  setClaudeModel(model: string) {
    const m = claudeModel(model);
    if (!m) throw new Error('Unknown model');
    this.settings = { ...this.settings, claudeModel: m };
    for (const b of this.members.values()) delete b.model; // "all bots" means all of them
    this.broadcast();
  }

  /** One Claude bot's model; applies from its next decision. */
  /** Which Claude model a player's coach uses; only theirs, the bots keep their own. */
  setCoachModel(id: string, model: string) {
    const m = claudeModel(model);
    if (!m) throw new Error('Unknown model');
    const me = this.members.get(id);
    if (!me || me.isBot) throw new Error('Not seated');
    me.coachModel = m;
    this.broadcast();
  }

  setBotModel(botId: string, model: string) {
    const m = claudeModel(model);
    if (!m) throw new Error('Unknown model');
    const b = this.members.get(botId);
    if (!b?.isBot || b.difficulty !== 'llm') throw new Error('That player is not a Claude bot');
    b.model = m;
    this.broadcast();
  }

  // ───────────── Pause ─────────────

  /** Pausing stops every clock: turns, the next deal, the run-it-twice choice, and the bots. */
  paused: { by: string; at: number } | null = null;
  /** A bot's move that came in while paused; it is played on resume. */
  private onResume: (() => void) | null = null;
  /** A bot is deciding (its decision is still on the way). */
  private botBusy = false;
  /** A bot's decided move waiting for its "think time"; kept across a pause. */
  private botMove: (() => void) | null = null;

  pause(id: string) {
    const m = this.members.get(id);
    if (!m || m.isBot) throw new Error('Only players at the table can pause');
    if (!this.started || this.ended) throw new Error('The game is not running');
    if (this.paused) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.botMove) this.onResume = this.botMove; // a bot already decided: it moves after the pause
    this.paused = { by: m.name, at: Date.now() };
    this.broadcast();
  }

  resume(id: string) {
    const m = this.members.get(id);
    if (!m || m.isBot) throw new Error('Only players at the table can resume');
    if (!this.paused) return;
    // Clocks pick up where they stopped.
    const away = Date.now() - this.paused.at;
    if (this.turnDeadline !== null) this.turnDeadline += away;
    if (this.nextDeadline !== null) this.nextDeadline += away;
    if (this.runChoice && !this.runChoice.decided) this.runChoice.deadline += away;
    this.paused = null;
    const fn = this.onResume;
    this.onResume = null;
    if (fn) {
      fn();
      this.broadcast();
    } else if (this.botBusy) this.broadcast(); // its move is played when it arrives
    else this.schedule();
  }

  /** A player logged in (or out, or changed their recorded voice) while at the table. */
  setAccount(id: string, account: MemberAccount | undefined) {
    const m = this.members.get(id);
    const l = this.ledger.get(id);
    if (!m || m.isBot) return;
    // A seat's history belongs to whoever held it first; logging in later doesn't move it.
    if (l && l.userId && account && l.userId !== account.userId) return;
    m.account = account;
    if (l && !l.recorded && account) l.userId = account.userId;
    this.broadcast();
  }

  /** Called with each finished game of a logged-in player, to save it to their history. */
  onRecord?: (userId: string, record: GameRecord) => void;
  startedAt = new Date();

  private record(l: Ledger, final: number) {
    if (!l.userId || l.recorded || !this.started || l.handsPlayed === 0) return;
    l.recorded = true;
    const players = [...this.ledger.values()].map((o) => {
      const seat = this.game.seatOf(o.id);
      const f = o.id === l.id ? final : seat >= 0 ? this.game.seats[seat]!.stack + (this.pending.get(o.id) ?? 0) : o.finalStack ?? 0;
      return { name: o.name, isBot: o.isBot, net: f - o.buyIn, me: o.id === l.id };
    });
    this.onRecord?.(l.userId, {
      roomCode: this.code, mode: this.mode, startedAt: this.startedAt,
      smallBlind: this.settings.smallBlind, bigBlind: this.settings.bigBlind,
      buyIn: l.buyIn, finalStack: final, handsPlayed: l.handsPlayed, handsWon: l.handsWon, biggestPot: l.biggestPot, players,
    });
  }

  reconnect(id: string, socketId: string): Member | null {
    const m = this.members.get(id);
    if (!m || m.isBot) return null;
    if (m.disconnectTimer) clearTimeout(m.disconnectTimer);
    m.socketId = socketId;
    m.connected = true;
    return m;
  }

  disconnect(socketId: string, onEmpty: () => void) {
    for (const m of this.members.values()) {
      if (m.socketId !== socketId) continue;
      m.connected = false;
      m.socketId = null;
      m.disconnectTimer = setTimeout(() => {
        this.leave(m.id);
        if (!this.humans().length) onEmpty();
      }, this.mode === 'ai' ? 5 * 60_000 : RECONNECT_GRACE_MS);
      this.checkEndVotes();
      // Between hands, a player who drops out shouldn't hold up the next one.
      if (this.game.phase === 'complete' && !this.ended) this.schedule();
      else this.broadcast();
    }
  }

  leave(id: string) {
    const m = this.members.get(id);
    if (!m) return;
    if (m.disconnectTimer) clearTimeout(m.disconnectTimer);
    const seat = this.game.seatOf(id);
    const l = this.ledger.get(id);
    if (seat >= 0) {
      if (l && !this.ended) {
        l.finalStack = this.game.seats[seat]!.stack + (this.pending.get(id) ?? 0);
        this.record(l, l.finalStack);
      }
      this.pending.delete(id);
      if (!this.ended) this.game.stand(seat);
    }
    this.members.delete(id);
    this.endVotes.delete(id);
    this.nextReady.delete(id);
    if (this.hostId === id) {
      const next = this.humans()[0];
      if (next) this.hostId = next.id;
    }
    if (this.ended) return;
    if (!this.started) this.ledger.delete(id);
    this.checkEndVotes();
    if (!this.ended) this.schedule();
  }

  humans() {
    return [...this.members.values()].filter((m) => !m.isBot);
  }

  // ───────────── Game flow ─────────────

  start() {
    if (this.started) return;
    if (!this.game.canStartHand()) throw new Error('Need at least 2 players');
    this.started = true;
    this.startedAt = new Date();
    if (this.game.startHand(rng)) this.beginHand();
    this.schedule();
  }

  /** Chips bought mid-hand, waiting for the hand to finish. */
  private pending = new Map<string, number>();

  /**
   * Buy more chips, at any time. As at a real table, chips bought while you are still in a hand
   * are added when the next hand starts.
   */
  rebuy(id: string, amount: number) {
    if (this.ended) throw new Error('The game has ended');
    if (this.settings.format === 'knockout') throw new Error('No rebuys in a knockout game');
    const seat = this.game.seatOf(id);
    const s = this.game.seats[seat];
    if (!s) throw new Error('Not seated');
    amount = Math.round(amount);
    if (!(amount >= this.settings.bigBlind)) throw new Error(`Buy at least ${this.settings.bigBlind} chips`);
    const total = s.stack + s.totalBet + (this.pending.get(id) ?? 0) + amount;
    if (total > MAX_STACK) throw new Error(`A stack can hold at most ${MAX_STACK.toLocaleString()} chips`);
    this.ledger.get(id)!.buyIn += amount;
    const inPlay = s.inHand && !s.folded && this.game.phase !== 'idle' && this.game.phase !== 'complete';
    if (inPlay) {
      this.pending.set(id, (this.pending.get(id) ?? 0) + amount);
      this.broadcast();
      return;
    }
    const wasBroke = s.stack === 0;
    s.stack += amount;
    // A broke player may be what the table is waiting on; otherwise don't disturb the current turn.
    if (wasBroke) this.schedule();
    else this.broadcast();
  }

  /** Add chips bought during the last hand. */
  private applyPending() {
    for (const [id, amt] of this.pending) {
      const s = this.game.seats[this.game.seatOf(id)];
      if (s) s.stack += amt;
    }
    this.pending.clear();
  }

  /** Humans who decide when the next hand starts: connected, seated, with chips (or chips on the way). */
  nextVoters(): string[] {
    if (this.game.phase !== 'complete' || this.ended) return [];
    return this.humans()
      .filter((m) => {
        if (!m.connected) return false;
        const s = this.game.seats[this.game.seatOf(m.id)];
        return !!s && s.stack + (this.pending.get(m.id) ?? 0) > 0;
      })
      .map((m) => m.id);
  }

  /** "Next hand": vs AI it deals at once; with friends, when everyone is ready (or soon after the first). */
  readyNext(id: string) {
    if (this.ended || this.game.phase !== 'complete') return;
    if (!this.nextVoters().includes(id)) throw new Error('You need chips to play the next hand');
    this.nextReady.add(id);
    if (this.mode === 'human' && this.nextDeadline === null) this.nextDeadline = Date.now() + NEXT_HAND_GRACE_MS;
    this.schedule();
  }

  /** Ask (or stop asking) to end the game. Vs AI, the player's request ends it right away. */
  voteEnd(id: string, want: boolean) {
    if (this.ended) return;
    if (!this.members.has(id)) throw new Error('Not in this room');
    if (!this.started) throw new Error('The game has not started');
    if (want) this.endVotes.add(id);
    else this.endVotes.delete(id);
    this.checkEndVotes();
    if (!this.ended) this.broadcast();
  }

  /** Humans whose agreement is needed to end the game (everyone connected). */
  endVoters(): string[] {
    return this.humans().filter((m) => m.connected).map((m) => m.id);
  }

  private checkEndVotes() {
    if (this.ended || !this.started) return;
    const voters = this.endVoters();
    if (voters.length && voters.every((id) => this.endVotes.has(id))) this.endGame();
  }

  endGame() {
    if (this.ended) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.version++;
    this.countHand();
    this.game.abortHand(); // a hand in progress is called off and its bets returned
    this.current = null;
    this.applyPending();
    this.ended = true;
    this.paused = null;
    this.onResume = null;
    this.turnDeadline = null;
    // The bots' styles are revealed now that the game is over.
    const personas = new Map([...this.members.values()].flatMap((m) => (m.persona ? [[m.id, reveal(m.persona, m.tiltEvents ?? 0)] as const] : [])));
    const rows: SummaryRow[] = [...this.ledger.values()].map((l) => {
      const seat = this.game.seatOf(l.id);
      const final = seat >= 0 ? this.game.seats[seat]!.stack : l.finalStack ?? 0;
      return {
        id: l.id, name: l.name, isBot: l.isBot, buyIn: l.buyIn, final, net: final - l.buyIn,
        handsWon: l.handsWon, biggestPot: l.biggestPot, left: seat < 0,
        persona: personas.get(l.id),
      };
    });
    if (this.settings.format === 'knockout') {
      // Players still in rank by chips, ahead of those knocked out.
      const alive = rows.filter((r) => !this.ledger.get(r.id)?.place && r.final > 0).sort((a, b) => b.final - a.final);
      alive.forEach((r, k) => (r.place = k + 1));
      for (const r of rows) r.place ??= this.ledger.get(r.id)?.place ?? alive.length + 1;
      rows.sort((a, b) => a.place! - b.place! || b.net - a.net);
    } else rows.sort((a, b) => b.net - a.net);
    this.summary = rows;
    for (const r of rows) {
      const l = this.ledger.get(r.id);
      if (l) this.record(l, r.final);
    }
    this.broadcast();
  }

  playerAction(id: string, action: Action) {
    if (this.ended) throw new Error('The game has ended');
    const seat = this.game.seatOf(id);
    if (seat < 0) throw new Error('Not seated');
    if (this.paused) throw new Error('The game is paused');
    const m = this.members.get(id);
    const advice = m?.assist && this.assistAllowed() ? this.preflopAdviceFor(seat) : null;
    const handNumber = this.game.handNumber;
    const facing = this.game.currentBet > (this.game.seats[seat]?.bet ?? 0);
    this.applyAction(seat, action);
    if (m && advice) {
      // Check the decision against the chart (all-in calls count as calls).
      const played = action.type === 'raise' ? 'raise' : action.type === 'call' ? (facing ? 'call' : 'check') : action.type;
      const verdict = judgePreflop(advice, played);
      m.assistLast = { handNumber, advice, played, inLine: verdict?.inLine ?? true };
      if (verdict) {
        const r = (m.assistReport ??= { decisions: 0, inLine: 0, leaks: new Map() });
        r.decisions++;
        if (verdict.inLine) r.inLine++;
        else if (verdict.leak) r.leaks.set(verdict.leak, (r.leaks.get(verdict.leak) ?? 0) + 1);
      }
      this.broadcast();
    }
  }

  private applyAction(seat: number, action: Action, thought?: { text: string; fallback?: boolean; note?: string }) {
    const s = this.game.seats[seat]!;
    const facingBet = this.game.currentBet > s.bet;
    const street = this.game.phase;
    const prevBet = s.bet;
    const levelBefore = this.game.betLevel;
    const unbet = this.game.currentBet === 0;
    this.game.act(seat, action);
    this.trackHud(s.id, action.type, street, levelBefore, facingBet, unbet);
    this.actionCount++;
    this.logAction(seat, street, prevBet, thought);
    const m = this.members.get(s.id);
    if (m) m.stats.decisions++;
    if (m && (action.type === 'call' || action.type === 'raise')) {
      m.stats.voluntary++;
      if (action.type === 'raise') m.stats.aggressive++;
      else if (facingBet) m.stats.calls++;
      // VPIP: put money in voluntarily preflop, counted once per hand.
      if (street === 'preflop' && !this.vpipSeen.has(m.id) && (action.type === 'raise' || facingBet)) {
        this.vpipSeen.add(m.id);
        m.stats.vpipHands++;
      }
    } else if (m && action.type === 'fold' && facingBet) {
      m.stats.voluntary++;
    }
    this.lastActivity = Date.now();
    this.schedule();
  }

  // ───────────── Hand log & Claude's reasoning ─────────────

  private vpipSeen = new Set<string>();
  /** This hand's spots for the table stats, each counted once per player. */
  private track = {
    seen: new Set<string>(), // "kind:id"
    opener: null as string | null,
    aggressor: null as string | null, // last preflop raiser
    cbetMade: false,
    foldedPreflop: new Set<string>(),
  };
  /** Notes Claude bots wrote this hand; they go into the notebooks when the hand is over. */
  private pendingNotes: { botId: string; targetId: string; note: string }[] = [];

  private trackHud(id: string, type: Action['type'], street: string, level: number, facingBet: boolean, unbet: boolean) {
    const h = this.members.get(id)?.hud;
    if (!h) return;
    const t = this.track;
    const once = (kind: string) => {
      const k = `${kind}:${id}`;
      if (t.seen.has(k)) return false;
      t.seen.add(k);
      return true;
    };
    const raise = type === 'raise';
    if (street === 'preflop') {
      if ((raise || (type === 'call' && facingBet)) && once('vpip')) h.vpip++;
      if (raise && once('pfr')) h.pfr++;
      if (level === 2 && id !== t.opener && once('3bspot')) {
        h.threeBetSpots++;
        if (raise) h.threeBets++;
      }
      if (level === 3 && id === t.opener && once('f3b')) {
        h.facedThreeBet++;
        if (type === 'fold') h.foldedToThreeBet++;
      }
      if (raise && level === 1) t.opener = id;
      if (raise) t.aggressor = id;
      if (type === 'fold') t.foldedPreflop.add(id);
    } else if (street === 'flop') {
      if (id === t.aggressor && unbet && once('cbspot')) {
        h.cbetSpots++;
        if (raise) {
          h.cbets++;
          t.cbetMade = true;
        }
      }
      if (t.cbetMade && level === 1 && facingBet && id !== t.aggressor && once('fcb')) {
        h.facedCbet++;
        if (type === 'fold') h.foldedToCbet++;
      }
    }
  }

  /** Flops seen and showdowns, once the hand is over. */
  private finishHud(log: HandReview) {
    const shown = new Set(log.shown.map((x) => x.seat));
    const won = new Set(log.winners.map((w) => w.seat));
    for (const pl of log.players) {
      const h = this.members.get(pl.id)?.hud;
      if (!h) continue;
      if (log.board.length >= 3 && !this.track.foldedPreflop.has(pl.id)) h.sawFlop++;
      if (shown.has(pl.seat)) {
        h.wentToShowdown++;
        if (won.has(pl.seat)) h.wonAtShowdown++;
      }
    }
    // Notes written during the hand join the notebooks now that it's over.
    for (const n of this.pendingNotes) {
      const bot = this.members.get(n.botId);
      if (!bot) continue;
      bot.notes ??= new Map();
      const list = bot.notes.get(n.targetId) ?? [];
      list.push(n.note);
      bot.notes.set(n.targetId, list.slice(-4));
    }
    this.pendingNotes = [];
  }

  private beginHand() {
    this.vpipSeen.clear();
    this.track = { seen: new Set(), opener: null, aggressor: null, cbetMade: false, foldedPreflop: new Set() };
    this.pendingNotes = [];
    const g = this.game;
    const n = g.seats.length;
    const dealt = g.seats.map((p, i) => (p?.inHand ? i : -1)).filter((i) => i >= 0);
    const fromButton = [...dealt].sort((a, b) => ((a - g.button + n) % n) - ((b - g.button + n) % n));
    const pos = positionNames(fromButton);
    this.current = {
      handNumber: g.handNumber,
      smallBlind: g.config.smallBlind,
      bigBlind: g.config.bigBlind,
      players: fromButton.map((i) => {
        const p = g.seats[i]!;
        const m = this.members.get(p.id);
        if (m) m.stats.hands++;
        if (m) (m.hud ??= newPlayerStats()).hands++;
        const lg = this.ledger.get(p.id);
        if (lg) lg.handsPlayed++;
        return { seat: i, id: p.id, name: p.name, isBot: !!m?.isBot, difficulty: m?.difficulty, position: pos[i], startStack: p.stack + p.bet };
      }),
      actions: [],
      thoughts: [],
      board: [],
      winners: [],
      shown: [],
    };
    // A Claude bot's reasoning about its rebuy shows up in this hand's review.
    for (const pl of this.current.players) {
      const m = this.members.get(pl.id);
      if (!m?.rebuyThought) continue;
      this.current.thoughts.push({ street: 'preflop', seat: pl.seat, name: pl.name, hole: [], board: [], label: 'Rebuy', text: m.rebuyThought });
      m.rebuyThought = undefined;
    }
    for (const [seat, kind] of [[g.sbSeat, 'SB'], [g.bbSeat, 'BB']] as const) {
      const p = g.seats[seat];
      if (p && p.bet > 0) this.current.actions.push({ street: 'preflop', seat, name: p.name, label: `Posts ${kind} ${p.bet}`, amount: p.bet });
    }
  }

  private logAction(seat: number, street: HandReview['actions'][number]['street'], prevBet: number, thought?: { text: string; fallback?: boolean; note?: string }) {
    const log = this.current;
    const p = this.game.seats[seat];
    if (!log || !p) return;
    const a = p.lastAction ?? 'Check';
    const label =
      a === 'Call' ? `Call ${p.bet - prevBet}` : /^(Bet|Raise|\d+-Bet)$/.test(a) ? `${a} to ${p.bet}` : a === 'All-in' ? `All-in (${p.bet})` : a;
    log.actions.push({ street, seat, name: p.name, label, amount: p.bet });
    if (thought?.text) {
      const board = [...this.game.board];
      // The board as it was when the decision was made (the action may have ended the street).
      const shownCards = street === 'preflop' ? 0 : street === 'flop' ? 3 : street === 'turn' ? 4 : 5;
      log.thoughts.push({ street, seat, name: p.name, hole: [...p.hole], board: board.slice(0, shownCards), label, text: thought.text, fallback: thought.fallback, note: thought.note });
    }
  }

  /** Close the hand's log once it's over. */
  private finishHand() {
    const g = this.game;
    const log = this.current;
    if (!log || log.handNumber !== g.handNumber || !g.result) return;
    log.board = [...g.board];
    if (g.board2) log.board2 = [...g.board2];
    const names = new Map(g.result.hands.map((h) => [h.seat, h.handName]));
    log.winners = g.result.winners.map((w) => ({ seat: w.seat, name: g.seats[w.seat]?.name ?? '?', amount: w.amount, handName: names.get(w.seat) ?? null }));
    log.shown = g.result.showdown ? g.result.hands.map((h) => ({ seat: h.seat, name: g.seats[h.seat]?.name ?? '?', hole: [...h.hole], handName: h.handName })) : [];
    this.logs.set(log.handNumber, log);
    this.current = null;
    this.finishHud(log);
    this.updateMoods(log);
    while (this.logs.size > MAX_LOGS) this.logs.delete(this.logs.keys().next().value!);
  }

  /** Bots' tilt after a hand: big losses rattle them (some styles more than others), wins calm them. */
  private updateMoods(log: HandReview) {
    const g = this.game;
    const winners = new Set(log.winners.map((w) => w.seat));
    const winnerNames = [...new Set(log.winners.map((w) => w.name))].join(' and ');
    const showed = new Set(log.shown.map((s) => s.seat));
    for (const pl of log.players) {
      const m = this.members.get(pl.id);
      if (!m?.persona) continue;
      const net = (g.seats[pl.seat]?.stack ?? 0) - pl.startStack;
      const before = m.tilt ?? 0;
      const r = nextTilt(before, m.persona, {
        net, startStack: pl.startStack, bigBlind: log.bigBlind, showdown: showed.has(pl.seat), won: winners.has(pl.seat),
      });
      m.tilt = r.tilt;
      if (r.tilted) {
        m.tiltEvents = (m.tiltEvents ?? 0) + 1;
        m.tiltNote = `Last hand (#${log.handNumber}) you lost ${-net} chips to ${winnerNames}${showed.has(pl.seat) ? ' at showdown' : ''}.`;
      } else if (m.tilt < 0.1) m.tiltNote = undefined;
    }
  }

  /** A finished hand's full log, Claude's reasoning included. Refuses the hand still being played. */
  handReview(n: number): HandReview {
    const log = this.logs.get(n);
    if (!log) throw new Error('No review for that hand');
    return log;
  }

  reviewHands(): number[] {
    return [...this.logs.values()].filter((l) => l.thoughts.length > 0).map((l) => l.handNumber);
  }

  /** What a player has shown about their style, for Claude's reads. */
  private profileOf = (id: string): OpponentProfile | null => {
    const m = this.members.get(id);
    if (!m) return null;
    const st = m.stats;
    const showdowns: string[] = [];
    for (const log of [...this.logs.values()].reverse()) {
      const shown = log.shown.find((x) => log.players.find((p) => p.seat === x.seat)?.id === id);
      if (!shown) continue;
      const acts = log.actions.filter((a) => a.seat === shown.seat && !a.label.startsWith('Posts')).map((a) => `${a.street} ${a.label.toLowerCase()}`);
      showdowns.push(`hand ${log.handNumber}: showed ${shown.hole.join(' ')} (${shown.handName}) after ${acts.join(', ') || 'no actions'}`);
      if (showdowns.length >= 3) break;
    }
    return {
      handsDealt: st.hands,
      voluntary: st.decisions ? st.voluntary / st.decisions : 0,
      aggression: st.voluntary ? st.aggressive / st.voluntary : 0,
      showdowns,
      stats: m.hud ?? newPlayerStats(),
    };
  };

  private aggressionOf = (id: string) => {
    const st = this.members.get(id)?.stats;
    if (!st || st.voluntary < 5) return 0.35;
    return st.aggressive / st.voluntary;
  };

  /** Record winners of a finished hand once. */
  private countHand() {
    const g = this.game;
    if (g.phase !== 'complete' || !g.result || this.countedHand === g.handNumber) return;
    this.countedHand = g.handNumber;
    this.finishHand();
    for (const w of g.result.winners) {
      const l = this.ledger.get(g.seats[w.seat]?.id ?? '');
      if (!l) continue;
      l.handsWon++;
      l.biggestPot = Math.max(l.biggestPot, w.amount);
    }
    if (this.settings.format === 'knockout') this.knockOut();
    else for (const m of this.members.values()) if (m.isBot) this.maybeBotRebuy(m);
  }

  private notify(text: string) {
    this.events.push({ id: ++this.eventId, text, at: Date.now() });
    if (this.events.length > 10) this.events.shift();
  }

  /** Knockout: players left with no chips are out. Several out in one hand: the bigger starting stack places higher. */
  private knockOut() {
    const g = this.game;
    const starts = new Map((this.current ?? this.logs.get(g.handNumber))?.players.map((p) => [p.id, p.startStack]) ?? []);
    const out = g.seats.filter((s) => s && s.stack === 0 && !this.ledger.get(s.id)?.place).map((s) => s!.id);
    if (!out.length) return;
    const alive = g.seats.filter((s) => s && s.stack > 0).length;
    out.sort((a, b) => (starts.get(b) ?? 0) - (starts.get(a) ?? 0));
    out.forEach((id, k) => {
      const l = this.ledger.get(id);
      if (!l) return;
      l.place = alive + k + 1;
      l.finalStack = 0;
      this.notify(`${l.name} is out in ${ordinal(l.place)} place`);
    });
  }

  /** Knockout is over when one player is left, or (with humans) when every human is out. */
  private knockoutOver() {
    if (this.settings.format !== 'knockout') return false;
    const alive = this.game.seats.filter((s) => s && s.stack > 0);
    if (alive.length <= 1) return true;
    const humans = this.humans();
    return humans.length > 0 && !humans.some((m) => alive.some((s) => s!.id === m.id));
  }

  /** Cash table: a broke bot buys back in, choosing how many buy-ins. */
  private maybeBotRebuy(m: Member) {
    const g = this.game;
    const seat = g.seatOf(m.id);
    const s = g.seats[seat];
    const l = this.ledger.get(m.id);
    if (!s || !l || s.stack > 0 || this.rebuying.has(m.id) || this.ended) return;
    const buyIn = this.settings.startingStack;
    const spot = {
      name: m.name,
      buyIn,
      bigBlind: this.settings.bigBlind,
      totalBoughtIn: l.buyIn,
      buyInsSoFar: Math.max(1, Math.round(l.buyIn / buyIn)),
      handsPlayed: l.handsPlayed,
      others: g.seats.filter((o) => o && o.id !== m.id && o.stack > 0).map((o) => ({ name: o!.name, stack: o!.stack, isHuman: !this.members.get(o!.id)?.isBot })),
      persona: m.persona,
      tilt: m.tilt ?? 0,
      maxBuyIns: Math.max(1, Math.floor(MAX_STACK / buyIn)),
    };
    this.rebuying.add(m.id);
    const done = (d: RebuyDecision) => {
      this.rebuying.delete(m.id);
      if (this.ended || !this.members.has(m.id) || g.seatOf(m.id) < 0) return;
      const amount = d.buyIns * buyIn;
      try {
        this.rebuy(m.id, amount);
      } catch {
        return;
      }
      this.notify(`${m.name} rebuys ${d.buyIns > 1 ? `${d.buyIns} buy-ins` : ''}${d.buyIns > 1 ? ' (' : ''}${amount.toLocaleString()}${d.buyIns > 1 ? ')' : ''}${d.tableTalk ? ` — “${d.tableTalk}”` : ''}`);
      if (d.reason) m.rebuyThought = `Rebuy for ${amount.toLocaleString()} (${d.buyIns} buy-in${d.buyIns > 1 ? 's' : ''}): ${d.reason}`;
      this.broadcast();
    };
    if (m.difficulty === 'llm') {
      claudeRebuy(spot, { lang: this.settings.reasoningLang, model: this.modelOf(m) }).then(done, () => done(ruleRebuy(spot)));
    } else done(ruleRebuy(spot));
  }

  // ───────────── Run it twice ─────────────

  /** Bots: careful styles like to cut the variance. */
  private botWantsTwice(m: Member) {
    const risk = m.persona?.traits.risk ?? 0.5;
    return Math.random() < 0.2 + (1 - risk) * 0.6;
  }

  private openRunChoice() {
    const g = this.game;
    const live = g.livePlayers();
    for (const i of live) g.seats[i]!.showCards = true; // all-in: cards face up
    const rc = { hand: g.handNumber, voters: live.map((i) => g.seats[i]!.id), votes: new Map<string, 'once' | 'twice'>(), deadline: Date.now() + RUN_CHOICE_MS, decided: null };
    this.runChoice = rc;
    for (const id of rc.voters) {
      const m = this.members.get(id);
      if (!m || (!m.isBot && !m.connected)) rc.votes.set(id, 'once');
      else if (m.isBot) rc.votes.set(id, this.botWantsTwice(m) ? 'twice' : 'once');
    }
    this.settleRunChoice();
  }

  /** Anyone choosing once (or not answering in time) means once; everyone choosing twice means twice. */
  private settleRunChoice(timedOut = false) {
    const rc = this.runChoice;
    if (!rc || rc.decided || rc.hand !== this.game.handNumber) return;
    const votes = rc.voters.map((id) => rc.votes.get(id));
    if (votes.includes('once') || timedOut) rc.decided = 'once';
    else if (votes.every((v) => v === 'twice')) {
      rc.decided = 'twice';
      this.game.runTwice();
    }
    if (rc.decided) rc.decidedAt = Date.now();
  }

  chooseRun(id: string, twice: boolean) {
    const rc = this.runChoice;
    if (!rc || rc.hand !== this.game.handNumber || rc.decided) throw new Error('Nothing to choose right now');
    if (!rc.voters.includes(id)) throw new Error('You are not in this all-in');
    if (rc.votes.has(id)) return;
    rc.votes.set(id, twice ? 'twice' : 'once');
    this.settleRunChoice();
    this.schedule();
  }

  /** Vs AI the table waits while the human player is broke and deciding whether to buy in. */
  private waitingForBuyIn() {
    if (this.mode !== 'ai' || this.settings.format === 'knockout') return false;
    return this.humans().some((m) => {
      const s = this.game.seats[this.game.seatOf(m.id)];
      return s && s.stack === 0;
    });
  }

  /** Decide what happens next and broadcast the state. */
  schedule() {
    if (this.ended) {
      this.broadcast();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.paused) {
      this.broadcast(); // everything waits for resume
      return;
    }
    this.botMove = null;
    const g = this.game;
    const key = `${g.handNumber}|${g.phase}|${g.toAct}|${this.actionCount}|${g.roundOver}`;
    // Rescheduling within the same turn (e.g. someone joins) must not reset the clock.
    const prevDeadline = key === this.turnKey ? this.turnDeadline : null;
    this.turnKey = key;
    this.turnDeadline = null;
    const v = ++this.version;
    const later = (ms: number, fn: () => void | Promise<void>) => {
      if (this.paused) {
        this.onResume = () => later(ms, fn);
        return;
      }
      this.timer = setTimeout(async () => {
        if (v !== this.version) return;
        if (this.paused) {
          this.onResume = () => later(0, fn);
          return;
        }
        try {
          await fn();
        } catch (e) {
          console.error(`[room ${this.code}]`, e);
          this.schedule();
        }
      }, ms);
    };

    if (!this.started) {
      this.broadcast();
      return;
    }

    if (g.phase === 'complete' || g.phase === 'idle') {
      this.countHand();
      const deal = () => {
        this.nextReady.clear();
        this.nextDeadline = null;
        if (this.rebuying.size) {
          later(500, deal); // a bot is still deciding how much to rebuy
          return;
        }
        if (this.knockoutOver()) {
          this.endGame();
          return;
        }
        for (const m of this.members.values()) m.chat = null;
        // Knockout: bots that are out leave the table.
        if (this.settings.format === 'knockout') {
          for (const m of [...this.members.values()]) {
            const seat = g.seatOf(m.id);
            if (m.isBot && seat >= 0 && g.seats[seat]!.stack === 0) g.stand(seat);
          }
        }
        this.applyPending();
        if (this.waitingForBuyIn()) {
          this.broadcast(); // resumes when the player buys in or ends the game
          return;
        }
        if (g.startHand(rng)) {
          this.beginHand();
          this.schedule();
        }
        else this.broadcast(); // not enough players with chips
      };
      if (g.phase === 'idle') later(1000, deal);
      else {
        // A finished hand waits for the players to start the next one.
        const voters = this.nextVoters();
        if (!voters.length) later(g.result?.showdown ? 5000 : 2500, deal); // only bots (or nobody with chips) left
        else if (voters.every((id) => this.nextReady.has(id))) later(250, deal);
        else if (this.nextDeadline !== null) later(Math.max(0, this.nextDeadline - Date.now()), deal);
      }
    } else if (g.roundOver) {
      if (g.isAllInRunout() && this.runChoice?.hand !== g.handNumber) this.openRunChoice();
      const rc = this.runChoice?.hand === g.handNumber ? this.runChoice : null;
      if (rc && !rc.decided) {
        later(Math.max(0, rc.deadline - Date.now()), () => {
          this.settleRunChoice(true);
          this.schedule();
        });
      } else {
        // Give the table a moment to see the choice before the cards come.
        const justDecided = rc?.decidedAt && Date.now() - rc.decidedAt < 500;
        later(justDecided ? 2000 : 1000, () => {
          g.advance();
          this.schedule();
        });
      }
    } else if (g.toAct >= 0) {
      const s = g.seats[g.toAct]!;
      const m = this.members.get(s.id);
      const seat = g.toAct;
      if (m?.isBot) {
        // Decide right away, then wait a human-like "think time" before acting.
        later(0, async () => {
          const started = Date.now();
          const bot = bots[m.difficulty ?? 'medium'];
          this.botBusy = true;
          const positions = Object.fromEntries((this.current?.players ?? []).map((p) => [p.seat, p.position]));
          const decision = await Promise.resolve(bot.decide({
            game: g,
            seat,
            aggressionOf: this.aggressionOf,
            history: this.current ? [...this.current.actions] : [],
            positions,
            profileOf: this.profileOf,
            isHuman: (pid) => !this.members.get(pid)?.isBot,
            lang: this.settings.reasoningLang,
            model: this.modelOf(m),
            persona: m.persona,
            tilt: m.tilt ?? 0,
            tiltNote: m.tiltNote,
            self: m.hud,
            notesOn: (pid) => m.notes?.get(pid) ?? [],
          })).finally(() => { this.botBusy = false; });
          // A note about another player waits for the end of the hand.
          let note: string | undefined;
          if (decision.opponentNote) {
            const target = g.seats.find((x) => x && x.id !== m.id && x.name.toLowerCase() === decision.opponentNote!.player.toLowerCase());
            if (target) {
              note = `${target.name}: ${decision.opponentNote.note}`;
              this.pendingNotes.push({ botId: m.id, targetId: target.id, note: decision.opponentNote.note });
            }
          }
          if (v !== this.version || g.toAct !== seat) return;
          const wait = Math.max(400, thinkTime(g, seat, decision.action) - (Date.now() - started));
          const move = () => {
            this.botMove = null;
            if (g.toAct !== seat) return;
            if (decision.chat) m.chat = decision.chat;
            try {
              this.applyAction(seat, decision.action, decision.thoughts ? { text: decision.thoughts, fallback: decision.fallback, note } : undefined);
            } catch {
              const legal = g.legalActions(seat);
              this.applyAction(seat, { type: legal?.canCheck ? 'check' : 'fold' });
            }
          };
          this.botMove = () => later(300, move);
          later(wait, move);
        });
      } else {
        // With the game assist on, a connected player has all the time they need.
        if (m?.assist && m.connected && this.assistAllowed()) {
          this.broadcast();
          return;
        }
        // Disconnected players get a short clock; connected ones the full turn.
        const secs = m && !m.connected ? 5 : TURN_SECONDS;
        this.turnDeadline = prevDeadline ?? Date.now() + secs * 1000;
        later(Math.max(0, this.turnDeadline - Date.now()), () => {
          const legal = g.legalActions(seat);
          this.applyAction(seat, { type: legal?.canCheck ? 'check' : 'fold' });
        });
      }
    }
    this.broadcast();
  }

  viewFor(id: string | null): TableView {
    const buyIns: Record<string, number> = {};
    for (const l of this.ledger.values()) buyIns[l.id] = l.buyIn;
    return buildView(
      this.game,
      id,
      (mid) => {
        const m = this.members.get(mid);
        return {
          isBot: m?.isBot ?? false, difficulty: m?.difficulty, model: m?.isBot && m.difficulty === 'llm' ? this.modelOf(m) : undefined, connected: m?.connected ?? false, chat: m?.chat ?? null,
          voice: m?.account && Object.keys(m.account.voice).length ? { userId: m.account.userId, keys: m.account.voice } : undefined,
        };
      },
      {
        roomCode: this.code,
        mode: this.mode,
        started: this.started,
        ended: this.ended,
        summary: this.summary,
        startingStack: this.settings.startingStack,
        endVotes: [...this.endVotes],
        endVoters: this.endVoters(),
        buyIns,
        pendingBuyIns: Object.fromEntries(this.pending),
        reviewHands: this.reviewHands(),
        nextReady: [...this.nextReady],
        nextVoters: this.nextVoters(),
        nextDeadline: this.nextDeadline,
        reasoningLang: this.settings.reasoningLang,
        claudeModel: this.settings.claudeModel,
        paused: this.paused,
        assist: this.assistView(id ?? undefined),
        format: this.settings.format,
        places: Object.fromEntries([...this.ledger.values()].flatMap((l) => (l.place ? [[l.id, l.place]] : []))),
        runChoice:
          this.runChoice && this.runChoice.hand === this.game.handNumber && this.game.phase !== 'idle'
            ? { voters: this.runChoice.voters, votes: Object.fromEntries(this.runChoice.votes), deadline: this.runChoice.deadline, decided: this.runChoice.decided }
            : null,
        events: this.events.filter((e) => Date.now() - e.at < 8000).map(({ id, text }) => ({ id, text })),
        turnDeadline: this.turnDeadline,
        turnSeconds: TURN_SECONDS,
        hostId: this.hostId,
        llmAvailable: llmAvailable(),
      },
    );
  }

  broadcast() {
    for (const m of this.members.values()) {
      if (m.socketId) this.io.to(m.socketId).emit('state', this.viewFor(m.id));
    }
  }

  /** Set once the room is thrown away, so late answers don't broadcast. */
  private closed = false;

  dispose() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.version++;
    for (const m of this.members.values()) if (m.disconnectTimer) clearTimeout(m.disconnectTimer);
  }
}

function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function cleanName(name: string) {
  return (name || 'Player').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
}

export class RoomManager {
  rooms = new Map<string, Room>();
  constructor(private io: Server) {
    // Sweep idle rooms every 10 minutes.
    setInterval(() => {
      const now = Date.now();
      for (const [code, room] of this.rooms) {
        const noHumans = !room.humans().some((m) => m.connected);
        if (noHumans && now - room.lastActivity > 30 * 60_000) this.delete(code);
      }
    }, 10 * 60_000).unref();
  }

  newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < 5; i++) code += CODE_CHARS[randomInt(0, CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  /** Saves a finished game to a logged-in player's history. */
  onRecord?: (userId: string, record: GameRecord) => void;

  create(opts: CreateOptions, socketId: string, account?: MemberAccount) {
    const code = this.newCode();
    const hostId = randomUUID();
    const room = new Room(this.io, code, opts, hostId);
    room.onRecord = (u, r) => this.onRecord?.(u, r);
    const host = room.addHuman(opts.name, socketId, hostId, account);
    this.rooms.set(code, room);
    if (opts.mode === 'ai') {
      const n = Math.max(1, Math.min(MAX_SEATS - 1, opts.bots ?? 3));
      for (let i = 0; i < n; i++) room.addBot(opts.difficulty ?? 'medium', opts.botModels?.[i]);
      room.start();
    } else {
      room.broadcast();
    }
    return { room, member: host };
  }

  get(code: string) {
    return this.rooms.get(code.toUpperCase().trim());
  }

  /** A player re-recorded their calls: tables they sit at use the new ones right away. */
  updateVoice(userId: string, voice: VoiceSet) {
    for (const room of this.rooms.values()) {
      for (const m of room.members.values()) {
        if (m.account?.userId === userId) room.setAccount(m.id, { userId, voice });
      }
    }
  }

  delete(code: string) {
    this.rooms.get(code)?.dispose();
    this.rooms.delete(code);
  }
}
