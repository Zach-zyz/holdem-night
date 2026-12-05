import { describe, it, expect } from 'vitest';
import { boardTexture, spotFacts } from './assist';

describe('spot facts', () => {
  it('pot odds and SPR', () => {
    const f = spotFacts({ hole: ['As', 'Kd'], board: [], pot: 150, toCall: 50, stack: 1000 });
    expect(f.street).toBe('preflop');
    expect(f.requiredEquity).toBeCloseTo(0.25); // 50 / (150 + 50)
    expect(f.spr).toBeCloseTo(950 / 200);
    expect(f.hand).toBeNull();
    const check = spotFacts({ hole: ['As', 'Kd'], board: ['2c', '7d', 'Th'], pot: 100, toCall: 0, stack: 400 });
    expect(check.requiredEquity).toBeNull();
    expect(check.spr).toBe(4);
  });

  it('a call bigger than the stack is capped at the stack', () => {
    const f = spotFacts({ hole: ['As', 'Kd'], board: [], pot: 300, toCall: 500, stack: 100 });
    expect(f.toCall).toBe(100);
    expect(f.requiredEquity).toBeCloseTo(0.25);
    expect(f.spr).toBe(0);
  });

  it('flush draw plus open-ended straight draw: 15 outs', () => {
    const f = spotFacts({ hole: ['9h', '8h'], board: ['Th', '7h', '2c'], pot: 100, toCall: 50, stack: 1000 });
    expect(f.outs).toBe(15);
    expect(f.draws.map((d) => d.name)).toEqual(['flush draw', 'open-ended straight draw']);
    expect(f.hitChance).toBeCloseTo(0.6);
  });

  it('gutshot on the turn', () => {
    const f = spotFacts({ hole: ['Js', 'Td'], board: ['8c', '7h', '2d', 'Ks'], pot: 100, toCall: 0, stack: 1000 });
    expect(f.draws).toEqual([{ name: 'gutshot straight draw', outs: 4 }]);
    expect(f.hitChance).toBeCloseTo(0.08);
  });

  it('a set counts its full-house and quads outs', () => {
    const f = spotFacts({ hole: ['7s', '7d'], board: ['7h', 'Kc', '2d'], pot: 100, toCall: 0, stack: 1000 });
    expect(f.hand?.name).toMatch(/Three/i);
    expect(f.draws).toEqual([{ name: 'full house or better', outs: 7 }]);
  });

  it('no draws on the river or with a made straight', () => {
    expect(spotFacts({ hole: ['9h', '8h'], board: ['Th', '7h', '2c', '3d', '4s'], pot: 100, toCall: 0, stack: 1000 }).outs).toBe(0);
    expect(spotFacts({ hole: ['9h', '8d'], board: ['Th', '7h', '6c'], pot: 100, toCall: 0, stack: 1000 }).draws).toEqual([]);
  });

  it('cards that only improve the board are not outs', () => {
    // Four hearts on the board: a fifth heart gives everyone a flush; only our heart counts.
    const f = spotFacts({ hole: ['2c', '3d'], board: ['Ah', 'Kh', '9h', '5h'], pot: 100, toCall: 0, stack: 1000 });
    expect(f.draws.find((d) => d.name === 'flush draw')).toBeUndefined();
  });
});

describe('board texture', () => {
  it('dry, rainbow, unpaired', () => {
    const t = boardTexture(['Kc', '7d', '2h'])!;
    expect(t.wetness).toBe('dry');
    expect(t.tags).toEqual(['rainbow']);
  });
  it('wet: two-tone and connected', () => {
    const t = boardTexture(['Jh', 'Th', '9c'])!;
    expect(t.wetness).toBe('wet');
    expect(t.tags).toEqual(['two-tone', 'connected']);
  });
  it('monotone and paired', () => {
    expect(boardTexture(['Ks', '8s', '3s'])!.monotone).toBe(true);
    const p = boardTexture(['Kd', 'Kc', '4h'])!;
    expect(p.paired).toBe(true);
    expect(p.wetness).toBe('dry');
  });
  it('wheel cards with an ace are connected', () => {
    expect(boardTexture(['Ac', '3d', '4h'])!.connected).toBe(true);
  });
  it('none before the flop', () => {
    expect(boardTexture([])).toBeNull();
  });
});
