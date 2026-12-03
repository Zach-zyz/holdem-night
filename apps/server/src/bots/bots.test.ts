import { describe, it, expect } from 'vitest';
import { HoldemGame, type Difficulty } from '@poker/engine';
import { bots } from './index';
import type { BotDecision } from './types';

function match(a: Difficulty, b: Difficulty, hands: number) {
  const g = new HoldemGame({ smallBlind: 10, bigBlind: 20, maxSeats: 4 });
  const kinds: Difficulty[] = [a, b, a, b];
  kinds.forEach((k, i) => g.sit(i, `${k}${i}`, k, 1000));
  const total = g.totalChips();
  const winnings: Record<string, number> = { [a]: 0, [b]: 0 };
  for (let h = 0; h < hands; h++) {
    // Rebuy busted players so the match keeps going; track net results.
    g.seats.forEach((s, i) => { if (s && s.stack === 0) { s.stack = 1000; winnings[kinds[i]] -= 1000; } });
    const before = g.seats.map((s) => s!.stack);
    g.startHand();
    let guard = 0;
    while (g.phase !== 'complete') {
      if (guard++ > 200) throw new Error('stuck');
      if (g.roundOver) { g.advance(); continue; }
      const seat = g.toAct;
      const d = bots[kinds[seat]].decide({ game: g, seat, aggressionOf: () => 0.35 }) as BotDecision;
      g.act(seat, d.action);
    }
    g.seats.forEach((s, i) => (winnings[kinds[i]] += s!.stack - before[i]));
    const rebought = -(winnings[a] + winnings[b]); void rebought;
  }
  return winnings;
}

describe('bots', () => {
  it('hard beats easy over many hands', () => {
    const w = match('hard', 'easy', 250);
    console.log('hard vs easy', w);
    expect(w.hard).toBeGreaterThan(w.easy);
  }, 120_000);
  it('medium plays without errors', () => {
    const w = match('medium', 'easy', 120);
    console.log('medium vs easy', w);
  }, 120_000);
});
