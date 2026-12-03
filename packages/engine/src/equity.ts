import { Card, newDeck, rankOf, suitOf, shuffle, Rng } from './cards';
import { scoreHand } from './evaluator';

/**
 * Monte Carlo estimate of the probability that `hole` wins against
 * `opponents` random hands given the current `board`. Ties count fractionally.
 */
export function estimateEquity(
  hole: Card[],
  board: Card[],
  opponents: number,
  iterations = 600,
  rng: Rng = Math.random,
): number {
  if (opponents <= 0) return 1;
  const used = new Set([...hole, ...board]);
  const stub = newDeck().filter((c) => !used.has(c));
  let total = 0;
  for (let it = 0; it < iterations; it++) {
    const deck = shuffle(stub.slice(), rng);
    let k = 0;
    const fullBoard = board.slice();
    while (fullBoard.length < 5) fullBoard.push(deck[k++]);
    const mine = scoreHand([...hole, ...fullBoard]);
    let best = 0;
    let tiedWithMe = 0;
    let lost = false;
    for (let o = 0; o < opponents; o++) {
      const s = scoreHand([deck[k++], deck[k++], ...fullBoard]);
      if (s > mine) { lost = true; break; }
      if (s === mine) tiedWithMe++;
      if (s > best) best = s;
    }
    if (!lost) total += 1 / (tiedWithMe + 1);
  }
  return total / iterations;
}

/**
 * Chen-formula-ish preflop strength, normalized to roughly 0..1.
 * AA ≈ 1, 72o ≈ 0.
 */
export function preflopStrength(hole: Card[]): number {
  const [r1, r2] = [rankOf(hole[0]), rankOf(hole[1])].sort((a, b) => b - a);
  const suited = suitOf(hole[0]) === suitOf(hole[1]);
  const base = (r: number) => (r === 14 ? 10 : r === 13 ? 8 : r === 12 ? 7 : r === 11 ? 6 : r / 2);
  let score = base(r1);
  if (r1 === r2) {
    score = Math.max(score * 2, 5);
  } else {
    if (suited) score += 2;
    const gap = r1 - r2 - 1;
    score -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
    if (gap <= 1 && r1 < 12) score += 1;
  }
  // Chen scores range about -1 .. 20
  return Math.max(0, Math.min(1, (score + 1) / 21));
}
