import { Card } from './cards';
import type { PreflopAdvice } from './preflop';

export interface AssistView {
  available: boolean;
  on: boolean;
  /** Show the preflop chart before you act, or only check your play after. */
  mode: 'before' | 'after';
  /** The chart's play for your hand, while it's your turn preflop (before mode only). */
  preflop: PreflopAdvice | null;
  /** Your last preflop decision this hand, against the chart. */
  last: AssistResult | null;
  /** The coach's conversation about your current (or last) decision. */
  coach: CoachView;
  /** Preflop decisions this game that had a chart. */
  report: { decisions: number; inLine: number; leaks: { text: string; count: number }[] };
}

export interface CoachCard {
  action: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all-in';
  amount: number;
  headline: string;
}

export interface CoachMessage {
  from: 'you' | 'coach';
  text: string;
  /** The coach's recommendation, on its first answer. */
  card?: CoachCard;
  /** Numbers the coach asked the code for while answering. */
  computed?: string[];
}

export interface CoachView {
  /** The coach can be asked (Claude reachable, logged in on the public site, under the daily limit). */
  available: boolean;
  reason?: string;
  /** The conversation is about the decision in front of you now. */
  current: boolean;
  status: 'idle' | 'thinking' | 'ready' | 'error';
  error?: string;
  messages: CoachMessage[];
  questionsLeft: number;
  /** Street the conversation is about. */
  street?: string;
  /** The Claude model the coach uses. */
  model: string;
}

export interface AssistResult {
  handNumber: number;
  advice: PreflopAdvice;
  played: 'fold' | 'check' | 'call' | 'raise';
  inLine: boolean;
}
import { HoldemGame, HandResult, LegalActions, Phase } from './game';

export type Difficulty = 'easy' | 'medium' | 'hard' | 'llm';

/** Calls a logged-in player recorded themselves: key → version. Played from /api/voices/:userId/:key. */
export interface SeatVoice {
  userId: string;
  keys: Record<string, number>;
}

export interface PublicSeat {
  voice?: SeatVoice;
  seat: number;
  id: string;
  name: string;
  stack: number;
  bet: number;
  /** Chips this player has put in the pot during the current hand (bets included). */
  committed: number;
  inHand: boolean;
  folded: boolean;
  allIn: boolean;
  lastAction: string | null;
  /** Hole cards if visible to the viewer, otherwise null entries for each hidden card. */
  cards: (Card | null)[];
  isBot: boolean;
  difficulty?: Difficulty;
  /** A Claude bot's model id. */
  model?: string;
  connected: boolean;
  isHost: boolean;
  chat?: string | null;
}

/** One action in a hand's log. `amount` is the player's total bet on that street afterwards. */
export interface HandLogAction {
  street: Phase;
  seat: number;
  name: string;
  /** Human-readable, e.g. "Raise to 40", "Call 20", "Check", "Posts BB 10". */
  label: string;
  amount: number;
}

/** A Claude bot's private reasoning for one decision. Only ever sent after the hand is over. */
export interface HandThought {
  street: Phase;
  seat: number;
  name: string;
  hole: Card[];
  board: Card[];
  label: string;
  text: string;
  /** True when Claude didn't answer and a simpler bot made the decision. */
  fallback?: boolean;
  /** A note Claude added to its notebook about another player ("Zach: …"). */
  note?: string;
}

/** Everything that happened in a finished hand, including Claude's reasoning. */
export interface HandReview {
  handNumber: number;
  smallBlind: number;
  bigBlind: number;
  players: { seat: number; id: string; name: string; isBot: boolean; difficulty?: Difficulty; position: string; startStack: number }[];
  actions: HandLogAction[];
  thoughts: HandThought[];
  board: Card[];
  /** The second board, when the all-in was run twice. */
  board2?: Card[];
  winners: { seat: number; name: string; amount: number; handName: string | null }[];
  shown: { seat: number; name: string; hole: Card[]; handName: string }[];
}

export interface SummaryRow {
  id: string;
  name: string;
  isBot: boolean;
  buyIn: number;
  final: number;
  net: number;
  handsWon: number;
  biggestPot: number;
  left: boolean;
  /** Knockout games: finishing place (1 = winner). */
  place?: number;
  /** A bot's playing style, revealed when the game ends. */
  persona?: {
    archetype: string;
    label: string;
    blurb: string;
    traits: { looseness: number; aggression: number; bluffing: number; risk: number; tiltProne: number };
    tiltEvents: number;
  };
}

/** Room-level fields the server adds on top of the game state. */
export interface RoomExtra {
  roomCode: string;
  mode: 'ai' | 'human';
  started: boolean;
  ended: boolean;
  summary: SummaryRow[] | null;
  startingStack: number;
  /** Player ids who asked to end the game. */
  endVotes: string[];
  /** Player ids whose vote is needed to end the game. */
  endVoters: string[];
  /** Finished hands that have Claude reasoning to review (fetch them with `handReview`). */
  reviewHands: number[];
  /** Between hands: who has clicked "Next hand", whose click is needed, and when it deals anyway. */
  nextReady: string[];
  nextVoters: string[];
  nextDeadline: number | null;
  /** Language Claude writes its hand notes in. */
  reasoningLang: 'en' | 'zh';
  /** Model the Claude bots use (an id from CLAUDE_MODELS). */
  claudeModel: string;
  /** Set while the game is paused: who paused it and when. */
  paused: { by: string; at: number } | null;
  /** The viewer's game assist: available only when they're the only human seated. */
  assist: AssistView;
  /** Cash table (rebuys allowed; broke bots buy back in) or knockout (broke players are out). */
  format: GameFormat;
  /** Knockout: places of players already out, by id. */
  places: Record<string, number>;
  /** After an all-in: who may choose to run the board once or twice, and what they chose. */
  runChoice: RunChoiceView | null;
  /** Recent table news (rebuys, knockouts) for a toast, newest last. */
  events: { id: number; text: string }[];
  /** Chips bought during a hand, added to the stack when the next hand starts, by id. */
  pendingBuyIns: Record<string, number>;
  /** Total chips each player has bought (starting stack + rebuys), by id. */
  buyIns: Record<string, number>;
  turnDeadline: number | null;
  turnSeconds: number;
  hostId: string;
  llmAvailable: boolean;
}

export interface TableView extends RoomExtra {
  phase: Phase;
  handNumber: number;
  board: Card[];
  /** The second board when an all-in is run twice. */
  board2: Card[] | null;
  pot: number;
  /** Pot + all bets currently on the table. */
  totalPot: number;
  button: number;
  sbSeat: number;
  bbSeat: number;
  toAct: number;
  currentBet: number;
  /** Bets made on this street (the big blind counts preflop); a raise now would be raiseName(betLevel + 1). */
  betLevel: number;
  bigBlind: number;
  smallBlind: number;
  seats: (PublicSeat | null)[];
  mySeat: number;
  legal: LegalActions | null;
  result: HandResult | null;
}

export type GameFormat = 'cash' | 'knockout';

export interface RunChoiceView {
  /** Players in the all-in who get a say. */
  voters: string[];
  votes: Record<string, 'once' | 'twice'>;
  deadline: number;
  /** Once anyone says once it's once; twice only if everyone says twice. */
  decided: 'once' | 'twice' | null;
}

export interface SeatMeta {
  voice?: SeatVoice;
  isBot: boolean;
  difficulty?: Difficulty;
  model?: string;
  connected: boolean;
  chat?: string | null;
}

export function buildView(
  game: HoldemGame,
  viewerId: string | null,
  meta: (id: string) => SeatMeta,
  extra: RoomExtra,
): TableView {
  const mySeat = viewerId ? game.seatOf(viewerId) : -1;
  const seats = game.seats.map((s, i): PublicSeat | null => {
    if (!s) return null;
    const visible = s.id === viewerId || s.showCards;
    const m = meta(s.id);
    return {
      seat: i,
      id: s.id,
      name: s.name,
      stack: s.stack,
      bet: s.bet,
      committed: s.inHand ? s.totalBet : 0,
      inHand: s.inHand,
      folded: s.folded,
      allIn: s.allIn,
      lastAction: s.lastAction,
      cards: s.hole.map((c) => (visible ? c : null)),
      isBot: m.isBot,
      difficulty: m.difficulty,
      model: m.model,
      connected: m.connected,
      isHost: s.id === extra.hostId,
      chat: m.chat ?? null,
      voice: m.voice,
    };
  });
  const bets = game.seats.reduce((a, s) => a + (s?.bet ?? 0), 0);
  return {
    ...extra,
    phase: game.phase,
    handNumber: game.handNumber,
    board: game.board,
    board2: game.board2,
    pot: game.pot,
    totalPot: game.pot + bets,
    button: game.button,
    sbSeat: game.sbSeat,
    bbSeat: game.bbSeat,
    toAct: game.roundOver ? -1 : game.toAct,
    currentBet: game.currentBet,
    betLevel: game.betLevel,
    bigBlind: game.config.bigBlind,
    smallBlind: game.config.smallBlind,
    seats,
    mySeat,
    legal: mySeat >= 0 ? game.legalActions(mySeat) : null,
    result: game.result,
  };
}
