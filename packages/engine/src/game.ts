import { Card, newDeck, shuffle, Rng } from './cards';
import { evaluate, HandValue } from './evaluator';

export type Phase = 'idle' | 'preflop' | 'flop' | 'turn' | 'river' | 'complete';

export type ActionType = 'fold' | 'check' | 'call' | 'raise';

export interface Action {
  type: ActionType;
  /** For 'raise': the total amount the player's bet this street becomes ("raise to"). */
  amount?: number;
}

export interface SeatState {
  id: string;
  name: string;
  stack: number;
  /** Chips put in on the current street (not yet collected into the pot). */
  bet: number;
  /** Chips put in during the whole hand. */
  totalBet: number;
  hole: Card[];
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  hasActed: boolean;
  actedAtRaise: number;
  lastAction: string | null;
  /** Shown at showdown. */
  showCards: boolean;
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callAmount: number;
  canRaise: boolean;
  /** Minimum "raise to" (total street bet). */
  minRaiseTo: number;
  /** Maximum "raise to" (all-in). */
  maxRaiseTo: number;
}

export interface Winner {
  seat: number;
  amount: number;
  handName: string | null;
  cards: Card[]; // winning five cards (empty if won uncontested)
}

export interface HandResult {
  winners: Winner[];
  showdown: boolean;
  hands: { seat: number; hole: Card[]; handName: string }[];
}

export interface GameConfig {
  smallBlind: number;
  bigBlind: number;
  maxSeats: number;
}

export class HoldemGame {
  config: GameConfig;
  seats: (SeatState | null)[];
  button = -1;
  sbSeat = -1;
  bbSeat = -1;
  board: Card[] = [];
  deck: Card[] = [];
  phase: Phase = 'idle';
  toAct = -1;
  currentBet = 0;
  minRaise = 0;
  fullRaiseCount = 0;
  /** Bets made on this street: preflop the big blind is the first, so an open is the 2nd and a re-raise a 3-bet. */
  betLevel = 0;
  pot = 0; // collected from previous streets
  /** True when the current betting round is finished and advance() should be called. */
  roundOver = false;
  handNumber = 0;
  result: HandResult | null = null;

  constructor(config: Partial<GameConfig> = {}) {
    this.config = { smallBlind: 10, bigBlind: 20, maxSeats: 9, ...config };
    this.seats = Array(this.config.maxSeats).fill(null);
  }

  // ───────────── Seating ─────────────

  sit(seat: number, id: string, name: string, stack: number) {
    if (this.seats[seat]) throw new Error('Seat taken');
    this.seats[seat] = {
      id, name, stack, bet: 0, totalBet: 0, hole: [], inHand: false, folded: false,
      allIn: false, hasActed: false, actedAtRaise: -1, lastAction: null, showCards: false,
    };
  }

  stand(seat: number) {
    const p = this.seats[seat];
    if (!p) return;
    if (p.inHand && this.isBetting()) {
      if (!p.folded) {
        if (this.toAct === seat) {
          this.act(seat, { type: 'fold' });
        } else {
          p.folded = true;
          p.lastAction = 'Fold';
          // Keep the current actor's turn: search starting just before them.
          this.afterAction((this.toAct - 1 + this.seats.length) % this.seats.length);
        }
      }
    }
    // Chips already committed stay in the pot via totalBet; remove the seat once the hand is done.
    if (this.isBetting() && p.inHand) {
      (p as SeatState & { leaving?: boolean }).leaving = true;
    } else {
      this.seats[seat] = null;
    }
  }

  emptySeat(): number {
    return this.seats.findIndex((s) => s === null);
  }

  seatOf(id: string): number {
    return this.seats.findIndex((s) => s?.id === id);
  }

  // ───────────── Hand lifecycle ─────────────

  isBetting() {
    return this.phase === 'preflop' || this.phase === 'flop' || this.phase === 'turn' || this.phase === 'river';
  }

  private nextSeat(from: number, pred: (p: SeatState, i: number) => boolean): number {
    const n = this.seats.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k + n) % n;
      const p = this.seats[i];
      if (p && pred(p, i)) return i;
    }
    return -1;
  }

  canStartHand() {
    return this.seats.filter((s) => s && s.stack > 0).length >= 2;
  }

  startHand(rng: Rng = Math.random): boolean {
    // Clean up players who left during the previous hand.
    this.seats = this.seats.map((s) => (s && (s as SeatState & { leaving?: boolean }).leaving ? null : s));
    if (!this.canStartHand()) {
      this.phase = 'idle';
      return false;
    }
    this.handNumber++;
    this.result = null;
    this.board = [];
    this.pot = 0;
    this.roundOver = false;
    for (const p of this.seats) {
      if (!p) continue;
      Object.assign(p, {
        bet: 0, totalBet: 0, hole: [], inHand: p.stack > 0, folded: false, allIn: false,
        hasActed: false, actedAtRaise: -1, lastAction: null, showCards: false,
      });
    }
    const active = (p: SeatState) => p.inHand;
    this.button = this.nextSeat(this.button, active);
    const headsUp = this.seats.filter((s) => s?.inHand).length === 2;
    this.sbSeat = headsUp ? this.button : this.nextSeat(this.button, active);
    this.bbSeat = this.nextSeat(this.sbSeat, active);

    this.deck = shuffle(newDeck(), rng);
    // Deal two cards to each player, starting left of the button.
    for (let round = 0; round < 2; round++) {
      let i = this.sbSeat;
      do {
        this.seats[i]!.hole.push(this.deck.pop()!);
        i = this.nextSeat(i, active);
      } while (i !== this.sbSeat);
    }

    this.phase = 'preflop';
    this.postBlind(this.sbSeat, this.config.smallBlind);
    this.postBlind(this.bbSeat, this.config.bigBlind);
    this.currentBet = this.config.bigBlind;
    this.minRaise = this.config.bigBlind;
    this.fullRaiseCount = 0;
    this.betLevel = 1;
    this.toAct = this.findNextToAct(this.bbSeat);
    if (this.toAct === -1) this.roundOver = true;
    return true;
  }

  private postBlind(seat: number, amount: number) {
    const p = this.seats[seat]!;
    this.putChips(p, Math.min(amount, p.stack));
  }

  private putChips(p: SeatState, amount: number) {
    p.stack -= amount;
    p.bet += amount;
    p.totalBet += amount;
    if (p.stack === 0) p.allIn = true;
  }

  private canAct(p: SeatState) {
    return p.inHand && !p.folded && !p.allIn;
  }

  private needsToAct(p: SeatState) {
    if (!this.canAct(p)) return false;
    if (p.hasActed && p.bet >= this.currentBet) return false;
    // A lone player who can still act and already matches the bet has nobody to play against.
    const others = this.seats.filter((s) => s && s !== p && this.canAct(s)).length;
    if (others === 0 && p.bet >= this.currentBet) return false;
    return true;
  }

  private findNextToAct(from: number): number {
    return this.nextSeat(from, (p) => this.needsToAct(p));
  }

  livePlayers(): number[] {
    const out: number[] = [];
    this.seats.forEach((s, i) => s && s.inHand && !s.folded && out.push(i));
    return out;
  }

  legalActions(seat: number): LegalActions | null {
    if (!this.isBetting() || this.roundOver || this.toAct !== seat) return null;
    const p = this.seats[seat]!;
    const toCall = Math.min(this.currentBet - p.bet, p.stack);
    const maxRaiseTo = p.bet + p.stack;
    const othersCanAct = this.seats.some((s) => s && s !== p && this.canAct(s));
    const reopened = !p.hasActed || p.actedAtRaise < this.fullRaiseCount;
    const canRaise = othersCanAct && reopened && maxRaiseTo > this.currentBet;
    const minRaiseTo = Math.min(this.currentBet + this.minRaise, maxRaiseTo);
    return {
      canFold: true,
      canCheck: toCall === 0,
      canCall: toCall > 0,
      callAmount: toCall,
      canRaise,
      minRaiseTo,
      maxRaiseTo,
    };
  }

  /** Apply an action. Throws on illegal actions. */
  act(seat: number, action: Action) {
    const legal = this.legalActions(seat);
    if (!legal) throw new Error('Not your turn');
    const p = this.seats[seat]!;

    switch (action.type) {
      case 'fold':
        p.folded = true;
        p.lastAction = 'Fold';
        break;
      case 'check':
        if (!legal.canCheck) throw new Error('Cannot check');
        p.lastAction = 'Check';
        break;
      case 'call':
        if (!legal.canCall) {
          if (legal.canCheck) { p.lastAction = 'Check'; break; }
          throw new Error('Cannot call');
        }
        this.putChips(p, legal.callAmount);
        p.lastAction = p.allIn ? 'All-in' : 'Call';
        break;
      case 'raise': {
        if (!legal.canRaise) throw new Error('Cannot raise');
        let to = Math.floor(action.amount ?? legal.minRaiseTo);
        to = Math.min(to, legal.maxRaiseTo);
        if (to < legal.minRaiseTo) throw new Error(`Raise must be at least ${legal.minRaiseTo}`);
        const increment = to - this.currentBet;
        this.putChips(p, to - p.bet);
        if (increment >= this.minRaise) {
          this.minRaise = increment;
          this.fullRaiseCount++;
        }
        if (to > this.currentBet) this.betLevel++;
        this.currentBet = to;
        p.lastAction = p.allIn ? 'All-in' : raiseName(this.betLevel);
        break;
      }
      default:
        throw new Error('Unknown action');
    }
    p.hasActed = true;
    p.actedAtRaise = this.fullRaiseCount;
    this.afterAction();
  }

  private afterAction(from = this.toAct) {
    const live = this.livePlayers();
    if (live.length === 1) {
      this.finishUncontested(live[0]);
      return;
    }
    const next = this.findNextToAct(from === -1 ? this.button : from);
    if (next === -1) {
      this.toAct = -1;
      this.roundOver = true;
    } else {
      this.toAct = next;
    }
  }

  private collectBets() {
    for (const p of this.seats) {
      if (!p) continue;
      this.pot += p.bet;
      p.bet = 0;
    }
  }

  /** Move to the next street (or showdown) once the betting round is over. */
  advance() {
    if (!this.roundOver || !this.isBetting()) return;
    this.collectBets();
    if (this.phase === 'river') {
      this.showdown();
      return;
    }
    this.deck.pop(); // burn
    if (this.phase === 'preflop') {
      this.board.push(this.deck.pop()!, this.deck.pop()!, this.deck.pop()!);
      this.phase = 'flop';
    } else if (this.phase === 'flop') {
      this.board.push(this.deck.pop()!);
      this.phase = 'turn';
    } else {
      this.board.push(this.deck.pop()!);
      this.phase = 'river';
    }
    this.currentBet = 0;
    this.minRaise = this.config.bigBlind;
    this.fullRaiseCount = 0;
    this.betLevel = 0;
    for (const p of this.seats) {
      if (!p || !p.inHand) continue;
      p.hasActed = false;
      p.actedAtRaise = -1;
      if (!p.folded && !p.allIn) p.lastAction = null;
    }
    this.toAct = this.findNextToAct(this.button);
    this.roundOver = this.toAct === -1;
  }

  /** Return any uncalled portion of the largest bet. */
  private refundUncalled() {
    const contributors = this.seats
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s && x.s.totalBet > 0) as { s: SeatState; i: number }[];
    contributors.sort((a, b) => b.s.totalBet - a.s.totalBet);
    if (contributors.length === 0) return;
    const top = contributors[0].s;
    const second = contributors[1]?.s.totalBet ?? 0;
    const excess = top.totalBet - second;
    if (excess > 0) {
      top.totalBet -= excess;
      top.stack += excess;
      if (top.stack > 0) top.allIn = false;
      // Take it back from wherever it currently sits.
      const fromBet = Math.min(top.bet, excess);
      top.bet -= fromBet;
      this.pot -= excess - fromBet;
    }
  }

  private finishUncontested(winnerSeat: number) {
    this.refundUncalled();
    this.collectBets();
    const w = this.seats[winnerSeat]!;
    const amount = this.pot;
    w.stack += amount;
    this.result = {
      winners: [{ seat: winnerSeat, amount, handName: null, cards: [] }],
      showdown: false,
      hands: [],
    };
    this.endHand();
  }

  /** Build main pot and side pots from total contributions. */
  computePots(): { amount: number; eligible: number[] }[] {
    const seatsIn = this.seats.map((s, i) => ({ s, i })).filter((x) => x.s && x.s.totalBet > 0) as {
      s: SeatState; i: number;
    }[];
    const levels = [...new Set(seatsIn.filter((x) => !x.s.folded).map((x) => x.s.totalBet))].sort((a, b) => a - b);
    const pots: { amount: number; eligible: number[] }[] = [];
    let prev = 0;
    for (const level of levels) {
      let amount = 0;
      for (const x of seatsIn) amount += Math.max(0, Math.min(x.s.totalBet, level) - prev);
      const eligible = seatsIn.filter((x) => !x.s.folded && x.s.totalBet >= level).map((x) => x.i);
      if (amount > 0) pots.push({ amount, eligible });
      prev = level;
    }
    // Chips from folded players above the highest live level (should be refunded already) go to the last pot.
    let leftover = 0;
    for (const x of seatsIn) leftover += Math.max(0, x.s.totalBet - prev);
    if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
    return pots;
  }

  private showdown() {
    this.refundUncalled();
    this.collectBets();
    const live = this.livePlayers();
    const values = new Map<number, HandValue>();
    for (const i of live) {
      const p = this.seats[i]!;
      p.showCards = true;
      values.set(i, evaluate([...p.hole, ...this.board]));
    }
    const pots = this.computePots();
    const winnings = new Map<number, Winner>();
    for (const pot of pots) {
      const best = Math.max(...pot.eligible.map((i) => values.get(i)!.score));
      const winners = pot.eligible.filter((i) => values.get(i)!.score === best);
      // Odd chips go to the first winner left of the button.
      const n = this.seats.length;
      const dist = (i: number) => (((i - this.button - 1) % n) + n) % n;
      winners.sort((a, b) => dist(a) - dist(b));
      const share = Math.floor(pot.amount / winners.length);
      let odd = pot.amount - share * winners.length;
      for (const i of winners) {
        const amt = share + (odd-- > 0 ? 1 : 0);
        this.seats[i]!.stack += amt;
        const hv = values.get(i)!;
        const w = winnings.get(i) ?? { seat: i, amount: 0, handName: hv.name, cards: hv.cards };
        w.amount += amt;
        winnings.set(i, w);
      }
    }
    this.pot = 0;
    this.result = {
      winners: [...winnings.values()],
      showdown: true,
      hands: live.map((i) => ({ seat: i, hole: this.seats[i]!.hole, handName: values.get(i)!.name })),
    };
    this.endHand();
  }

  private endHand() {
    this.pot = 0;
    this.phase = 'complete';
    this.toAct = -1;
    this.roundOver = false;
  }

  /** Cancel the hand in progress and give every player back what they put in. */
  abortHand() {
    if (this.isBetting()) {
      for (const p of this.seats) {
        if (!p) continue;
        p.stack += p.totalBet;
        p.bet = 0;
        p.totalBet = 0;
      }
    }
    this.seats = this.seats.map((s) => (s && (s as SeatState & { leaving?: boolean }).leaving ? null : s));
    for (const p of this.seats) {
      if (!p) continue;
      Object.assign(p, { inHand: false, folded: false, allIn: false, hole: [], lastAction: null, showCards: false });
    }
    this.pot = 0;
    this.board = [];
    this.result = null;
    this.phase = 'idle';
    this.toAct = -1;
    this.roundOver = false;
  }

  setBlinds(smallBlind: number, bigBlind: number) {
    this.config.smallBlind = smallBlind;
    this.config.bigBlind = bigBlind;
  }

  /** Run out remaining streets quickly (used by tests/simulations). */
  runToCompletion() {
    while (this.isBetting() && this.roundOver) this.advance();
  }

  totalChips(): number {
    return this.seats.reduce((sum, s) => sum + (s ? s.stack + s.bet : 0), 0) + this.pot;
  }
}

/** What the bet that brings a street to `level` is called: Bet, Raise, 3-Bet, 4-Bet… */
export function raiseName(level: number): string {
  if (level <= 1) return 'Bet';
  if (level === 2) return 'Raise';
  return `${level}-Bet`;
}
