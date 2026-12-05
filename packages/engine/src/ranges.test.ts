import { describe, it, expect } from 'vitest';
import { estimateRange, equityVsRanges, rangeFromText, rangeText, rangeWidth, topRange } from './ranges';
import { HAND_CLASSES } from './preflop';

describe('ranges', () => {
  it('writes a range out in full notation and reads it back', () => {
    const text = 'TT-77, AQs+, K9s-K6s, 65s, AKo';
    expect(rangeText(rangeFromText(text))).toBe(text);
    expect(rangeText(rangeFromText('22+, A2s+'))).toBe('22+, A2s+');
    const wide = topRange(0.45);
    expect(rangeFromText(rangeText(wide))).toEqual(wide); // nothing is cut off
  });
  it('lists hands played only sometimes separately', () => {
    const r = rangeFromText('AA').map((f, i) => (HAND_CLASSES[i] === 'KK' ? 0.3 : f));
    expect(rangeText(r)).toBe('AA; sometimes KK');
  });
  it('equity against a range', () => {
    expect(equityVsRanges(['As', 'Ad'], [], [rangeFromText('KK')], 3000)).toBeCloseTo(0.82, 1);
  });
  it('a limper rarely has a premium hand', () => {
    const fb = [0, 1, 2, 3];
    const est = estimateRange({ fromButton: fb, actions: [{ seat: 3, kind: 'call' }], stacks: { 0: 1000, 1: 1000, 2: 1000, 3: 1000 }, bigBlind: 10 }, 3);
    expect(est.range[HAND_CLASSES.indexOf('AA')]).toBeLessThan(0.5);
    expect(est.range[HAND_CLASSES.indexOf('76s')]).toBe(1);
    expect(rangeWidth(est.range)).toBeGreaterThan(0.3);
  });
});
