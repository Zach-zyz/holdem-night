// Game assist: exact facts about the current spot, computed in code (never guessed by a model).

import { Card, newDeck, rankOf, suitOf } from './cards';
import { evaluate, HandCategory } from './evaluator';

export interface BoardTexture {
  /** "dry", "semi-wet" or "wet". */
  wetness: 'dry' | 'semi-wet' | 'wet';
  paired: boolean;
  /** Most cards of one suit on the board. */
  suitCount: number;
  monotone: boolean;
  twoTone: boolean;
  /** A straight is possible with two hole cards. */
  straightPossible: boolean;
  /** Three or more board cards within a five-rank window (a connected board). */
  connected: boolean;
  /** Highest board card rank (2–14). */
  high: number;
  /** Short words for the panel, e.g. ["two-tone", "connected"]. */
  tags: string[];
}

export interface Draw {
  name: string;
  outs: number;
}

export interface SpotFacts {
  street: 'preflop' | 'flop' | 'turn' | 'river';
  /** What it costs to call, and the pot you'd be calling into (with everyone's bets). */
  toCall: number;
  pot: number;
  /** The share of the final pot you pay when you call: the equity a call needs to break even. */
  requiredEquity: number | null;
  /** Stack-to-pot ratio: your stack behind divided by the pot. */
  spr: number;
  /** Your made hand now (postflop only). */
  hand: { name: string; category: HandCategory } | null;
  /** Draws to a straight or better (flush, straight, full house), and how many cards complete each. */
  draws: Draw[];
  /** Distinct cards that make you a straight or better (only cards that use your hole cards count). */
  outs: number;
  /** Rough chance to hit one of those outs by the river: the "rule of 2 and 4". */
  hitChance: number | null;
  texture: BoardTexture | null;
}

const RANKS_LOW_ACE = (r: number) => (r === 14 ? [14, 1] : [r]);

/** Ranks present, with the ace also counted as 1 for wheel straights. */
function rankSet(cards: Card[]): Set<number> {
  const s = new Set<number>();
  for (const c of cards) for (const r of RANKS_LOW_ACE(rankOf(c))) s.add(r);
  return s;
}

/** Straight windows (lowest rank 1..10) that the given cards fill at least `need` ranks of. */
function windows(ranks: Set<number>, need: number): number[] {
  const out: number[] = [];
  for (let lo = 1; lo <= 10; lo++) {
    let n = 0;
    for (let r = lo; r < lo + 5; r++) if (ranks.has(r)) n++;
    if (n >= need) out.push(lo);
  }
  return out;
}

export function boardTexture(board: Card[]): BoardTexture | null {
  if (board.length < 3) return null;
  const ranks = board.map(rankOf);
  const paired = new Set(ranks).size < ranks.length;
  const suits = new Map<string, number>();
  for (const c of board) suits.set(suitOf(c), (suits.get(suitOf(c)) ?? 0) + 1);
  const suitCount = Math.max(...suits.values());
  const monotone = suitCount >= 3;
  const twoTone = !monotone && suitCount === 2 && board.length === 3;
  const rs = rankSet(board);
  const straightPossible = windows(rs, 3).length > 0;
  const connected = straightPossible;
  const high = Math.max(...ranks);
  // Wetness: how many strong draws the board allows.
  let wet = 0;
  if (monotone) wet += 2;
  else if (suitCount === 2) wet += 1;
  // The more straight windows the board fills three of, the more straights and draws are out there.
  if (windows(rs, 4).length || windows(rs, 3).length >= 2) wet += 2;
  else if (straightPossible) wet += 1;
  if (paired) wet -= 1;
  const wetness = wet >= 3 ? 'wet' : wet >= 1 ? 'semi-wet' : 'dry';
  const tags: string[] = [];
  if (paired) tags.push('paired');
  if (monotone) tags.push(suitCount >= 4 ? `${suitCount} of one suit` : 'monotone');
  else if (suitCount === 2) tags.push(board.length === 3 ? 'two-tone' : 'flush draw possible');
  else tags.push('rainbow');
  if (straightPossible) tags.push('connected');
  if (high <= 9) tags.push('low');
  return { wetness, paired, suitCount, monotone, twoTone, straightPossible, connected, high, tags };
}

function suitCountOf(cards: Card[], suit: string): number {
  return cards.filter((c) => suitOf(c) === suit).length;
}

/** Cards that make a straight or better using at least one hole card, by draw. */
function drawsFor(hole: Card[], board: Card[]): { draws: Draw[]; outs: number } {
  if (board.length < 3 || board.length >= 5) return { draws: [], outs: 0 };
  const now = evaluate([...hole, ...board]);
  if (now.category >= HandCategory.Straight) return { draws: [], outs: 0 };
  const seen = new Set([...hole, ...board]);
  const unseen = newDeck().filter((c) => !seen.has(c));
  let flushOuts = 0;
  let straightOuts = 0;
  let boatOuts = 0;
  const outCards = new Set<Card>();
  for (const c of unseen) {
    const all = [...hole, ...board, c];
    const mine = evaluate(all);
    if (mine.category < HandCategory.Straight) continue;
    // It must be our hand that improved, not just the board.
    const boardOnly = board.length + 1 >= 5 ? evaluate([...board, c]) : null;
    if (boardOnly && boardOnly.score >= mine.score) continue;
    outCards.add(c);
    // A card can complete more than one draw (a flush card that also makes the straight): count it for each.
    if (mine.category >= HandCategory.FullHouse && mine.category !== HandCategory.StraightFlush) { boatOuts++; continue; }
    if (suitCountOf(all, suitOf(c)) >= 5) flushOuts++;
    if (windows(rankSet(all), 5).length) straightOuts++;
  }
  const draws: Draw[] = [];
  if (flushOuts) draws.push({ name: 'flush draw', outs: flushOuts });
  if (straightOuts) draws.push({ name: straightOuts >= 8 ? 'open-ended straight draw' : straightOuts >= 4 ? 'gutshot straight draw' : 'straight draw', outs: straightOuts });
  if (boatOuts) draws.push({ name: 'full house or better', outs: boatOuts });
  return { draws, outs: outCards.size };
}

export function spotFacts(o: { hole: Card[]; board: Card[]; pot: number; toCall: number; stack: number }): SpotFacts {
  const street = o.board.length === 0 ? 'preflop' : o.board.length === 3 ? 'flop' : o.board.length === 4 ? 'turn' : 'river';
  const call = Math.min(o.toCall, o.stack);
  const requiredEquity = call > 0 ? call / (o.pot + call) : null;
  const spr = o.pot > 0 ? Math.max(0, o.stack - call) / (o.pot + call) : 0;
  const hand = o.board.length >= 3 ? (({ name, category }) => ({ name, category }))(evaluate([...o.hole, ...o.board])) : null;
  const { draws, outs } = drawsFor(o.hole, o.board);
  const hitChance = outs ? Math.min(1, outs * (street === 'flop' ? 4 : 2) / 100) : null;
  return { street, toCall: call, pot: o.pot, requiredEquity, spr, hand, draws, outs, hitChance, texture: boardTexture(o.board) };
}
