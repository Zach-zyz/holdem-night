import type { Action, HandLogAction, HoldemGame } from '@poker/engine';
import type { Persona } from './persona';
import type { PlayerStats } from './stats';

/** What a bot can know about an opponent from watching them play. */
export interface OpponentProfile {
  handsDealt: number;
  /** Share of decisions facing a bet or with chips to put in where they called or raised. */
  voluntary: number;
  /** Bets/raises as a share of their voluntary actions (0..1). */
  aggression: number;
  /** Recent hands they showed down, e.g. "hand 9: Kh Qd (Pair of Kings) after betting the river". */
  showdowns: string[];
  /** The full table stats ("HUD"). */
  stats?: PlayerStats;
}

export interface BotContext {
  game: HoldemGame;
  seat: number;
  /** Fraction (0..1) of an opponent's voluntary actions that were bets/raises. */
  aggressionOf: (id: string) => number;
  /** This hand's actions so far, blinds included. */
  history?: HandLogAction[];
  /** Position names for this hand, by seat ("BTN", "SB", "BB", "UTG", …). */
  positions?: Record<number, string>;
  profileOf?: (id: string) => OpponentProfile | null;
  /** Whether a seat belongs to a human player. */
  isHuman?: (id: string) => boolean;
  /** Language for Claude's hand notes and table talk. Default English. */
  lang?: ReasoningLang;
  /** Claude model id for the Claude bot. */
  model?: string;
  /** The bot's playing style and current mood. */
  persona?: Persona;
  tilt?: number;
  tiltNote?: string;
  /** How the bot itself has played this game: its table image. */
  self?: PlayerStats;
  /** This bot's own notes on other players, by player id. */
  notesOn?: (id: string) => string[];
}

export type ReasoningLang = 'en' | 'zh';

export interface Bot {
  decide(ctx: BotContext): Promise<BotDecision> | BotDecision;
}

export interface BotDecision {
  action: Action;
  chat?: string;
  /** Private reasoning, revealed after the hand. */
  thoughts?: string;
  /** True when a simpler bot stood in for Claude. */
  fallback?: boolean;
  /** Something Claude learned about another player, for its notebook. */
  opponentNote?: { player: string; note: string };
}
