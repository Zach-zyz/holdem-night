import { Card, rankOf, suitOf, rankName } from './cards';

export enum HandCategory {
  HighCard = 0,
  Pair,
  TwoPair,
  ThreeOfAKind,
  Straight,
  Flush,
  FullHouse,
  FourOfAKind,
  StraightFlush,
}

export interface HandValue {
  score: number; // higher is better; comparable across hands
  category: HandCategory;
  name: string;
  cards: Card[]; // the best five cards
}

function scoreOf(category: number, tiebreak: number[]): number {
  let s = category;
  for (let i = 0; i < 5; i++) s = s * 16 + (tiebreak[i] ?? 0);
  return s;
}

/** Evaluate exactly five cards. */
export function evaluate5(cards: Card[]): HandValue {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const isFlush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  let straightHigh = 0;
  if (counts.size === 5) {
    if (ranks[0] - ranks[4] === 4) straightHigh = ranks[0];
    else if (ranks[0] === 14 && ranks[1] === 5) straightHigh = 5; // wheel A-2-3-4-5
  }

  let category: HandCategory;
  let tiebreak: number[];
  let name: string;

  if (straightHigh && isFlush) {
    category = HandCategory.StraightFlush;
    tiebreak = [straightHigh];
    name = straightHigh === 14 ? 'Royal Flush' : `Straight Flush, ${rankName(straightHigh)} high`;
  } else if (groups[0][1] === 4) {
    category = HandCategory.FourOfAKind;
    tiebreak = [groups[0][0], groups[1][0]];
    name = `Four of a Kind, ${rankName(groups[0][0], true)}`;
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = HandCategory.FullHouse;
    tiebreak = [groups[0][0], groups[1][0]];
    name = `Full House, ${rankName(groups[0][0], true)} over ${rankName(groups[1][0], true)}`;
  } else if (isFlush) {
    category = HandCategory.Flush;
    tiebreak = ranks;
    name = `Flush, ${rankName(ranks[0])} high`;
  } else if (straightHigh) {
    category = HandCategory.Straight;
    tiebreak = [straightHigh];
    name = `Straight, ${rankName(straightHigh)} high`;
  } else if (groups[0][1] === 3) {
    category = HandCategory.ThreeOfAKind;
    tiebreak = groups.map((g) => g[0]);
    name = `Three of a Kind, ${rankName(groups[0][0], true)}`;
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = HandCategory.TwoPair;
    tiebreak = groups.map((g) => g[0]);
    name = `Two Pair, ${rankName(groups[0][0], true)} and ${rankName(groups[1][0], true)}`;
  } else if (groups[0][1] === 2) {
    category = HandCategory.Pair;
    tiebreak = groups.map((g) => g[0]);
    name = `Pair of ${rankName(groups[0][0], true)}`;
  } else {
    category = HandCategory.HighCard;
    tiebreak = ranks;
    name = `High Card, ${rankName(ranks[0])}`;
  }

  return { score: scoreOf(category, tiebreak), category, name, cards };
}

/** Evaluate the best five-card hand out of 5–7 cards. */
export function evaluate(cards: Card[]): HandValue {
  if (cards.length < 5) throw new Error('Need at least 5 cards');
  let best: HandValue | null = null;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const v = evaluate5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || v.score > best.score) best = v;
          }
  return best!;
}

/** Fast score-only evaluation for simulations. */
export function scoreHand(cards: Card[]): number {
  let best = 0;
  const n = cards.length;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) {
            const s = evaluate5([cards[a], cards[b], cards[c], cards[d], cards[e]]).score;
            if (s > best) best = s;
          }
  return best;
}
