import { describe, it, expect } from 'vitest';
import { chartIndex, chartPos, chartWidth, getChart, handClass, judgePreflop, parseRange, preflopAdvice, preflopEquity, solvePushFold, HAND_CLASSES, type PreflopSpotInput } from './preflop';

describe('hand classes and ranges', () => {
  it('names hands', () => {
    expect(handClass(['As', 'Kd'])).toBe('AKo');
    expect(handClass(['7h', 'Th'])).toBe('T7s');
    expect(handClass(['5c', '5d'])).toBe('55');
    expect(HAND_CLASSES).toHaveLength(169);
  });
  it('parses range notation', () => {
    expect(parseRange('QQ+').sort()).toEqual(['AA', 'KK', 'QQ']);
    expect(parseRange('44-22').sort()).toEqual(['22', '33', '44']);
    expect(parseRange('ATs+').sort()).toEqual(['AJs', 'AKs', 'AQs', 'ATs']);
    expect(parseRange('A5s-A3s').sort()).toEqual(['A3s', 'A4s', 'A5s']);
    expect(parseRange('KQo, 76s')).toEqual(['KQo', '76s']);
    expect(() => parseRange('AK')).toThrow();
  });
  it('every chart builds, with sensible widths', () => {
    for (const g of chartIndex()) for (const id of g.ids) {
      const c = getChart(id)!;
      expect(c, id).toBeTruthy();
      for (const f of c.cells) expect(f.raise + f.call + f.fold).toBeCloseTo(1);
    }
    const w = (id: string) => chartWidth(getChart(id)!).raise;
    expect(w('open:UTG')).toBeGreaterThan(0.12);
    expect(w('open:UTG')).toBeLessThan(w('open:CO'));
    expect(w('open:CO')).toBeLessThan(w('open:BTN'));
    expect(getChart('open:UTG')!.cells[HAND_CLASSES.indexOf('AA')].raise).toBe(1);
    expect(getChart('open:UTG')!.cells[HAND_CLASSES.indexOf('72o')].fold).toBe(1);
  });
});

describe('equity and push/fold', () => {
  it('all-in equity table', () => {
    expect(preflopEquity('AA', 'KK')).toBeCloseTo(0.82, 1);
    expect(preflopEquity('KK', 'AA')).toBeCloseTo(0.18, 1);
    expect(preflopEquity('AKs', 'QQ')).toBeCloseTo(0.46, 1);
  });
  it('heads-up 10bb is close to the known equilibrium (shove ~58%, call ~37%)', () => {
    const s = solvePushFold(1, 10);
    const share = (f: number[]) => f.reduce((a, x, i) => a + x * (HAND_CLASSES[i].length === 2 ? 6 : HAND_CLASSES[i][2] === 's' ? 4 : 12), 0) / 1326;
    expect(share(s.push)).toBeGreaterThan(0.52);
    expect(share(s.push)).toBeLessThan(0.64);
    expect(share(s.callers[0])).toBeGreaterThan(0.31);
    expect(share(s.callers[0])).toBeLessThan(0.43);
    // Shorter stacks shove wider.
    expect(share(solvePushFold(1, 5).push)).toBeGreaterThan(share(solvePushFold(1, 15).push));
  });
});

// Six players from the button: seats 0 BTN, 1 SB, 2 BB, 3 UTG, 4 HJ, 5 CO.
const base = (over: Partial<PreflopSpotInput>): PreflopSpotInput => ({
  hero: 5, hole: ['Ah', 'Jd'], fromButton: [0, 1, 2, 3, 4, 5], actions: [],
  stacks: { 0: 1000, 1: 1000, 2: 1000, 3: 1000, 4: 1000, 5: 1000 }, bigBlind: 10, ...over,
});

describe('spot → chart', () => {
  it('positions by seats from the button', () => {
    expect(chartPos([0, 1, 2, 3, 4, 5], 3)).toBe('UTG');
    expect(chartPos([0, 1, 2, 3, 4, 5], 5)).toBe('CO');
    expect(chartPos([0, 1, 2, 3], 3)).toBe('CO'); // 4-handed: first to act is really the cutoff
    expect(chartPos([0, 1, 2, 3, 4, 5, 6, 7, 8], 4)).toBe('UTG'); // 9-handed early seats use UTG
  });
  it('first in: open chart', () => {
    const a = preflopAdvice(base({ actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }] }));
    expect(a.chartId).toBe('open:CO');
    expect(a.hand).toBe('AJo');
    expect(a.freq!.raise).toBe(1);
  });
  it('facing an open: keyed by both seats', () => {
    const a = preflopAdvice(base({ hero: 2, hole: ['9s', '8s'], actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }, { seat: 5, kind: 'fold' }, { seat: 0, kind: 'raise' }, { seat: 1, kind: 'fold' }] }));
    expect(a.chartId).toBe('vsOpen:BB:BTN');
    expect(a.spot).toBe('BB vs BTN open');
    expect(a.freq!.call).toBeGreaterThan(0);
  });
  it('facing a 3-bet, in or out of position', () => {
    const oop = preflopAdvice(base({ hero: 5, actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }, { seat: 5, kind: 'raise' }, { seat: 0, kind: 'raise' }, { seat: 1, kind: 'fold' }, { seat: 2, kind: 'fold' }] }));
    expect(oop.chartId).toBe('vs3bet:CO:oop');
    const ip = preflopAdvice(base({ hero: 5, actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }, { seat: 5, kind: 'raise' }, { seat: 0, kind: 'fold' }, { seat: 1, kind: 'fold' }, { seat: 2, kind: 'raise' }] }));
    expect(ip.chartId).toBe('vs3bet:CO:ip');
  });
  it('facing a 4-bet after your 3-bet', () => {
    const a = preflopAdvice(base({ hero: 0, hole: ['Kh', 'Kd'], actions: [{ seat: 3, kind: 'raise' }, { seat: 4, kind: 'fold' }, { seat: 5, kind: 'fold' }, { seat: 0, kind: 'raise' }, { seat: 1, kind: 'fold' }, { seat: 2, kind: 'fold' }, { seat: 3, kind: 'raise' }] }));
    expect(a.chartId).toBe('vs4bet:early');
    expect(a.freq!.raise).toBe(1);
  });
  it('no chart for limps and squeezes', () => {
    expect(preflopAdvice(base({ actions: [{ seat: 3, kind: 'call' }, { seat: 4, kind: 'fold' }] })).chartId).toBeNull();
    expect(preflopAdvice(base({ hero: 0, actions: [{ seat: 3, kind: 'raise' }, { seat: 4, kind: 'call' }, { seat: 5, kind: 'fold' }] })).chartId).toBeNull();
  });
  it('short stacks: push/fold, and calling a shove', () => {
    const short = { 0: 100, 1: 1000, 2: 1000, 3: 1000, 4: 1000, 5: 120 };
    const push = preflopAdvice(base({ stacks: short, actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }] }));
    expect(push.chartId).toBe('push:3:12'); // CO, three players behind, 12bb effective
    const call = preflopAdvice(base({ hero: 2, stacks: short, actions: [{ seat: 3, kind: 'fold' }, { seat: 4, kind: 'fold' }, { seat: 5, kind: 'raise', allIn: true }, { seat: 0, kind: 'fold' }, { seat: 1, kind: 'fold' }] }));
    expect(call.chartId).toBe('vsPush:3:2:12');
    expect(call.labels!.call).toBe('Call');
  });
  it('heads-up', () => {
    const a = preflopAdvice(base({ hero: 0, fromButton: [0, 1], stacks: { 0: 1000, 1: 1000 } }));
    expect(a.chartId).toBe('open:HU');
    const b = preflopAdvice(base({ hero: 1, fromButton: [0, 1], stacks: { 0: 1000, 1: 1000 }, actions: [{ seat: 0, kind: 'raise' }] }));
    expect(b.chartId).toBe('vsOpen:HU');
  });
  it('depth note away from 100bb', () => {
    const deep = preflopAdvice(base({ stacks: { 0: 3000, 1: 3000, 2: 3000, 3: 3000, 4: 3000, 5: 3000 } }));
    expect(deep.note).toMatch(/300bb/);
  });
  it('judges a play against the chart', () => {
    const a = preflopAdvice(base({ hole: ['7c', '2d'] }));
    expect(judgePreflop(a, 'fold')!.inLine).toBe(true);
    const bad = judgePreflop(a, 'raise')!;
    expect(bad.inLine).toBe(false);
    expect(bad.leak).toBe('Opening too wide');
  });
});
