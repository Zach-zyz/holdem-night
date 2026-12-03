import { describe, it, expect } from 'vitest';
import { evaluate, HandCategory } from './evaluator';
import { HoldemGame } from './game';
import { estimateEquity, preflopStrength } from './equity';

const ev = (s: string) => evaluate(s.split(' '));

describe('evaluator', () => {
  it('ranks categories', () => {
    expect(ev('As Ks Qs Js Ts 2c 3d').name).toBe('Royal Flush');
    expect(ev('9h 8h 7h 6h 5h Ac Ad').category).toBe(HandCategory.StraightFlush);
    expect(ev('Ac Ad Ah As 2c 3d 4h').category).toBe(HandCategory.FourOfAKind);
    expect(ev('Kc Kd Kh 7s 7c 3d 2h').name).toBe('Full House, Kings over 7s');
    expect(ev('Ac 9c 7c 4c 2c Kd Qh').category).toBe(HandCategory.Flush);
    expect(ev('Ac 2d 3h 4s 5c Kd Qh').name).toBe('Straight, Five high');
    expect(ev('Tc Jd Qh Ks Ac 2d 3h').name).toBe('Straight, Ace high');
    expect(ev('7c 7d 7h Ks 2c 3d 9h').category).toBe(HandCategory.ThreeOfAKind);
    expect(ev('Ac Ad 8h 8s 2c 3d 9h').name).toBe('Two Pair, Aces and 8s');
    expect(ev('Qc Qd 8h 7s 2c 3d 9h').name).toBe('Pair of Queens');
    expect(ev('Ac Jd 8h 7s 2c 3d 9h').category).toBe(HandCategory.HighCard);
  });
  it('compares kickers and ties', () => {
    expect(ev('Ac Ad Kh 7s 2c 3d 9h').score).toBeGreaterThan(ev('As Ah Qh 7s 2c 3d 9h').score);
    expect(ev('Ac Ad Kh Qs Jc 3d 2h').score).toBe(ev('As Ah Kd Qc Jh 4d 2c').score);
    expect(ev('6c 2d 3h 4s 5c Kd Qh').score).toBeGreaterThan(ev('Ac 2d 3h 4s 5c Kd Qh').score);
  });
});

function setup(stacks: number[]) {
  const g = new HoldemGame({ smallBlind: 10, bigBlind: 20 });
  stacks.forEach((s, i) => g.sit(i, `p${i}`, `P${i}`, s));
  return g;
}

describe('game', () => {
  it('posts blinds and folds around to the big blind', () => {
    const g = setup([1000, 1000, 1000]);
    g.startHand();
    expect(g.button).toBe(0);
    expect(g.seats[1]!.bet).toBe(10);
    expect(g.seats[2]!.bet).toBe(20);
    expect(g.toAct).toBe(0);
    g.act(0, { type: 'fold' });
    g.act(1, { type: 'fold' });
    expect(g.phase).toBe('complete');
    expect(g.seats[2]!.stack).toBe(1010);
    expect(g.seats[1]!.stack).toBe(990);
  });

  it('gives the big blind an option and heads-up button acts first preflop', () => {
    const g = setup([1000, 1000]);
    g.startHand();
    expect(g.sbSeat).toBe(g.button);
    expect(g.toAct).toBe(g.button);
    g.act(g.button, { type: 'call' });
    expect(g.toAct).toBe(g.bbSeat);
    expect(g.legalActions(g.bbSeat)!.canCheck).toBe(true);
    g.act(g.bbSeat, { type: 'check' });
    expect(g.roundOver).toBe(true);
    g.advance();
    expect(g.phase).toBe('flop');
    expect(g.board.length).toBe(3);
    expect(g.toAct).toBe(g.bbSeat); // BB acts first postflop heads-up
  });

  it('enforces min raise', () => {
    const g = setup([1000, 1000, 1000]);
    g.startHand();
    const l = g.legalActions(0)!;
    expect(l.minRaiseTo).toBe(40);
    expect(() => g.act(0, { type: 'raise', amount: 30 })).toThrow();
    g.act(0, { type: 'raise', amount: 100 });
    expect(g.legalActions(1)!.minRaiseTo).toBe(180);
  });

  it('builds side pots correctly', () => {
    const g = setup([100, 300, 1000]);
    g.startHand(); // button 0, sb 1, bb 2
    g.act(0, { type: 'raise', amount: 100 }); // all-in 100
    g.act(1, { type: 'raise', amount: 300 }); // all-in 300
    g.act(2, { type: 'call' });
    expect(g.roundOver).toBe(true);
    const pots = g.computePots();
    expect(pots).toEqual([
      { amount: 300, eligible: [0, 1, 2] },
      { amount: 400, eligible: [1, 2] },
    ]);
    g.runToCompletion();
    expect(g.phase).toBe('complete');
    expect(g.totalChips()).toBe(1400);
  });

  it('abortHand refunds everything that was bet', () => {
    const g = setup([1000, 1000, 1000]);
    g.startHand();
    g.act(0, { type: 'raise', amount: 200 });
    g.act(1, { type: 'call' });
    g.abortHand();
    expect(g.seats.filter(Boolean).map((s) => s!.stack)).toEqual([1000, 1000, 1000]);
    expect(g.phase).toBe('idle');
    expect(g.startHand()).toBe(true);
  });

  it('refunds uncalled bets', () => {
    const g = setup([1000, 1000]);
    g.startHand();
    g.act(g.button, { type: 'raise', amount: 500 });
    g.act(g.bbSeat, { type: 'fold' });
    expect(g.seats[g.button]!.stack).toBe(1020);
  });

  it('conserves chips over many random hands', () => {
    let seed = 42;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let t = 0; t < 30; t++) {
      const g = setup([500, 800, 1200, 300, 1000, 700]);
      const total = g.totalChips();
      for (let h = 0; h < 60 && g.startHand(rng); h++) {
        let guard = 0;
        while (g.phase !== 'complete') {
          if (guard++ > 500) throw new Error('stuck');
          if (g.roundOver) { g.advance(); continue; }
          const s = g.toAct;
          const l = g.legalActions(s)!;
          const r = rng();
          if (r < 0.15) g.act(s, { type: 'fold' });
          else if (r < 0.7 || !l.canRaise) g.act(s, { type: l.canCheck ? 'check' : 'call' });
          else g.act(s, { type: 'raise', amount: l.minRaiseTo + Math.floor(rng() * (l.maxRaiseTo - l.minRaiseTo)) });
          expect(g.totalChips()).toBe(total);
        }
        expect(g.totalChips()).toBe(total);
        for (const s of g.seats) expect(s ? s.stack : 0).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('equity', () => {
  it('aces beat 72o preflop', () => {
    expect(estimateEquity(['As', 'Ah'], [], 1, 2000)).toBeGreaterThan(0.75);
    expect(preflopStrength(['As', 'Ah'])).toBeGreaterThan(preflopStrength(['7d', '2c']));
  });
});

describe('raise names', () => {
  it('counts 3-bets and 4-bets preflop, and bet/raise/3-bet postflop', () => {
    const g = new HoldemGame({ smallBlind: 5, bigBlind: 10, maxSeats: 4 });
    for (let i = 0; i < 4; i++) g.sit(i, `p${i}`, `P${i}`, 10_000);
    g.startHand();
    const raise = (to: number) => { const s = g.toAct; g.act(s, { type: 'raise', amount: to }); return g.seats[s]!.lastAction; };
    expect(raise(30)).toBe('Raise');
    expect(raise(90)).toBe('3-Bet');
    expect(raise(270)).toBe('4-Bet');
    expect(raise(800)).toBe('5-Bet');
    while (!g.roundOver) g.act(g.toAct, { type: 'call' });
    g.advance();
    expect(raise(100)).toBe('Bet');
    expect(raise(300)).toBe('Raise');
    expect(raise(900)).toBe('3-Bet');
  });
});

describe('run it twice', () => {
  it('deals two boards from the all-in and splits every pot between them', () => {
    for (let t = 0; t < 200; t++) {
      const g = setup([1000, 600, 1000]);
      g.startHand();
      const total = g.totalChips();
      // Preflop: everyone all-in (a side pot between the two big stacks).
      g.act(g.toAct, { type: 'raise', amount: 1000 });
      while (!g.roundOver) g.act(g.toAct, { type: 'call' });
      expect(g.isAllInRunout()).toBe(true);
      g.runTwice();
      g.runToCompletion();
      expect(g.phase).toBe('complete');
      const runs = g.result!.runs!;
      expect(runs).toHaveLength(2);
      expect(runs[0].board).toHaveLength(5);
      expect(runs[1].board).toHaveLength(5);
      expect(new Set([...runs[0].board, ...runs[1].board]).size).toBe(10); // all different cards
      const perRun = runs.map((r) => r.winners.reduce((a, w) => a + w.amount, 0));
      expect(perRun[0] + perRun[1]).toBe(2600);
      expect(perRun[0] - perRun[1]).toBeLessThanOrEqual(1); // half each (odd chips to the first run)
      expect(g.totalChips()).toBe(total);
    }
  });

  it('shares the cards dealt before the all-in', () => {
    const g = setup([1000, 1000]);
    g.startHand();
    g.act(g.toAct, { type: 'call' });
    g.act(g.toAct, { type: 'check' });
    g.advance(); // flop
    g.act(g.toAct, { type: 'raise', amount: 980 });
    g.act(g.toAct, { type: 'call' });
    expect(g.isAllInRunout()).toBe(true);
    const flop = [...g.board];
    g.runTwice();
    g.runToCompletion();
    expect(g.result!.runs![0].board.slice(0, 3)).toEqual(flop);
    expect(g.result!.runs![1].board.slice(0, 3)).toEqual(flop);
    expect(g.result!.runs![1].board.slice(3)).not.toEqual(g.result!.runs![0].board.slice(3));
  });

  it('is not offered while someone can still bet', () => {
    const g = setup([1000, 1000, 1000]);
    g.startHand();
    g.act(g.toAct, { type: 'call' });
    g.act(g.toAct, { type: 'call' });
    g.act(g.toAct, { type: 'check' });
    expect(g.roundOver).toBe(true);
    expect(g.isAllInRunout()).toBe(false);
    expect(() => g.runTwice()).toThrow();
  });
});
