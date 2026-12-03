import { randomInt, randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { HoldemGame, buildView, type Action, type Difficulty, type HandReview, type SummaryRow, type TableView } from '@poker/engine';
import { bots, llmAvailable } from './bots';
import { positionNames } from './bots/prompt';
import type { OpponentProfile, ReasoningLang } from './bots/types';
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
const newStats = () => ({ hands: 0, decisions: 0, voluntary: 0, aggressive: 0 });

const rng = () => randomInt(0, 2 ** 32) / 2 ** 32;
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

interface Member {
  id: string; // also the private session token
  name: string;
  socketId: string | null;
  isBot: boolean;
  difficulty?: Difficulty;
  connected: boolean;
  chat: string | null;
  stats: { hands: number; decisions: number; voluntary: number; aggressive: number };
  disconnectTimer?: NodeJS.Timeout;
  /** Set when the player is logged in to an account. */
  account?: MemberAccount;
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
}

export interface Settings {
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
  /** Language Claude writes its hand notes in. */
  reasoningLang: ReasoningLang;
}

export interface CreateOptions extends Partial<Settings> {
  name: string;
  mode: 'ai' | 'human';
  bots?: number;
  difficulty?: Difficulty;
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
  return { startingStack, smallBlind, bigBlind, reasoningLang };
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
    return m;
  }

  addBot(difficulty: Difficulty) {
    if (difficulty === 'llm' && !llmAvailable()) throw new Error('Claude bot is not configured on this server');
    const used = new Set([...this.ledger.values()].map((m) => m.name));
    const pool = BOT_NAMES.filter((n) => !used.has(n));
    const name = pool[randomInt(0, pool.length)] ?? `Bot ${this.members.size + 1}`;
    this.seatMember({ id: randomUUID(), name, socketId: null, isBot: true, difficulty, connected: true, chat: null, stats: newStats() });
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
    this.turnDeadline = null;
    const rows: SummaryRow[] = [...this.ledger.values()].map((l) => {
      const seat = this.game.seatOf(l.id);
      const final = seat >= 0 ? this.game.seats[seat]!.stack : l.finalStack ?? 0;
      return {
        id: l.id, name: l.name, isBot: l.isBot, buyIn: l.buyIn, final, net: final - l.buyIn,
        handsWon: l.handsWon, biggestPot: l.biggestPot, left: seat < 0,
      };
    });
    rows.sort((a, b) => b.net - a.net);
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
    this.applyAction(seat, action);
  }

  private applyAction(seat: number, action: Action, thought?: { text: string; fallback?: boolean }) {
    const s = this.game.seats[seat]!;
    const facingBet = this.game.currentBet > s.bet;
    const street = this.game.phase;
    const prevBet = s.bet;
    this.game.act(seat, action);
    this.actionCount++;
    this.logAction(seat, street, prevBet, thought);
    const m = this.members.get(s.id);
    if (m) m.stats.decisions++;
    if (m && (action.type === 'call' || action.type === 'raise')) {
      m.stats.voluntary++;
      if (action.type === 'raise') m.stats.aggressive++;
    } else if (m && action.type === 'fold' && facingBet) {
      m.stats.voluntary++;
    }
    this.lastActivity = Date.now();
    this.schedule();
  }

  // ───────────── Hand log & Claude's reasoning ─────────────

  private beginHand() {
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
    for (const [seat, kind] of [[g.sbSeat, 'SB'], [g.bbSeat, 'BB']] as const) {
      const p = g.seats[seat];
      if (p && p.bet > 0) this.current.actions.push({ street: 'preflop', seat, name: p.name, label: `Posts ${kind} ${p.bet}`, amount: p.bet });
    }
  }

  private logAction(seat: number, street: HandReview['actions'][number]['street'], prevBet: number, thought?: { text: string; fallback?: boolean }) {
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
      log.thoughts.push({ street, seat, name: p.name, hole: [...p.hole], board: board.slice(0, shownCards), label, text: thought.text, fallback: thought.fallback });
    }
  }

  /** Close the hand's log once it's over. */
  private finishHand() {
    const g = this.game;
    const log = this.current;
    if (!log || log.handNumber !== g.handNumber || !g.result) return;
    log.board = [...g.board];
    const names = new Map(g.result.hands.map((h) => [h.seat, h.handName]));
    log.winners = g.result.winners.map((w) => ({ seat: w.seat, name: g.seats[w.seat]?.name ?? '?', amount: w.amount, handName: names.get(w.seat) ?? null }));
    log.shown = g.result.showdown ? g.result.hands.map((h) => ({ seat: h.seat, name: g.seats[h.seat]?.name ?? '?', hole: [...h.hole], handName: h.handName })) : [];
    this.logs.set(log.handNumber, log);
    this.current = null;
    while (this.logs.size > MAX_LOGS) this.logs.delete(this.logs.keys().next().value!);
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
  }

  /** Vs AI the table waits while the human player is broke and deciding whether to buy in. */
  private waitingForBuyIn() {
    if (this.mode !== 'ai') return false;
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
    const g = this.game;
    const key = `${g.handNumber}|${g.phase}|${g.toAct}|${this.actionCount}|${g.roundOver}`;
    // Rescheduling within the same turn (e.g. someone joins) must not reset the clock.
    const prevDeadline = key === this.turnKey ? this.turnDeadline : null;
    this.turnKey = key;
    this.turnDeadline = null;
    const v = ++this.version;
    const later = (ms: number, fn: () => void | Promise<void>) => {
      this.timer = setTimeout(async () => {
        if (v !== this.version) return;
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
        for (const m of this.members.values()) m.chat = null;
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
      later(1000, () => {
        g.advance();
        this.schedule();
      });
    } else if (g.toAct >= 0) {
      const s = g.seats[g.toAct]!;
      const m = this.members.get(s.id);
      const seat = g.toAct;
      if (m?.isBot) {
        // Decide right away, then wait a human-like "think time" before acting.
        later(0, async () => {
          const started = Date.now();
          const bot = bots[m.difficulty ?? 'medium'];
          const positions = Object.fromEntries((this.current?.players ?? []).map((p) => [p.seat, p.position]));
          const decision = await bot.decide({
            game: g,
            seat,
            aggressionOf: this.aggressionOf,
            history: this.current ? [...this.current.actions] : [],
            positions,
            profileOf: this.profileOf,
            isHuman: (pid) => !this.members.get(pid)?.isBot,
            lang: this.settings.reasoningLang,
          });
          if (v !== this.version || g.toAct !== seat) return;
          const wait = Math.max(400, thinkTime(g, seat, decision.action) - (Date.now() - started));
          later(wait, () => {
            if (g.toAct !== seat) return;
            if (decision.chat) m.chat = decision.chat;
            try {
              this.applyAction(seat, decision.action, decision.thoughts ? { text: decision.thoughts, fallback: decision.fallback } : undefined);
            } catch {
              const legal = g.legalActions(seat);
              this.applyAction(seat, { type: legal?.canCheck ? 'check' : 'fold' });
            }
          });
        });
      } else {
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
          isBot: m?.isBot ?? false, difficulty: m?.difficulty, connected: m?.connected ?? false, chat: m?.chat ?? null,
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

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    this.version++;
    for (const m of this.members.values()) if (m.disconnectTimer) clearTimeout(m.disconnectTimer);
  }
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
      for (let i = 0; i < n; i++) room.addBot(opts.difficulty ?? 'medium');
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
