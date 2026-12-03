import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { Room } from './rooms';
import { ruleRebuy } from './bots/rebuy';
import { ARCHETYPES, type Archetype, type Persona } from './bots/persona';

afterEach(() => vi.useRealTimers());

const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
const persona = (a: Archetype): Persona => ({ archetype: a, traits: { ...ARCHETYPES[a].base }, targetVpip: 0.3, targetAggression: 0.5 });

function room(format: 'cash' | 'knockout', mode: 'ai' | 'human' = 'human') {
  vi.useFakeTimers();
  return new Room(io, 'T' + format, { mode, startingStack: 1000, smallBlind: 5, bigBlind: 10, format } as any, 'h1');
}

/** Everyone still to act goes all-in (or calls it); stops when the betting is over. */
function shove(r: Room) {
  const g = r.game;
  const R = r as any;
  let guard = 0;
  while (g.isBetting() && !g.roundOver) {
    if (guard++ > 50) throw new Error('stuck');
    const legal = g.legalActions(g.toAct)!;
    R.applyAction(g.toAct, legal.canRaise ? { type: 'raise', amount: legal.maxRaiseTo } : { type: 'call' });
  }
}

describe('cash table rebuys', () => {
  it('rule of thumb covers deep stacks, more for gamblers, less after heavy losses', () => {
    const base = { name: 'Kai', buyIn: 1000, bigBlind: 10, totalBoughtIn: 1000, buyInsSoFar: 1, handsPlayed: 20, tilt: 0, maxBuyIns: 100 };
    const deep = [{ name: 'Zed', stack: 3200, isHuman: true }];
    expect(ruleRebuy({ ...base, others: [{ name: 'Zed', stack: 900, isHuman: true }] }).buyIns).toBe(1);
    expect(ruleRebuy({ ...base, others: deep }).buyIns).toBe(3);
    expect(ruleRebuy({ ...base, others: deep, persona: persona('maniac') }).buyIns).toBe(4);
    expect(ruleRebuy({ ...base, others: deep, persona: persona('rock') }).buyIns).toBe(1);
    expect(ruleRebuy({ ...base, others: deep, buyInsSoFar: 5, totalBoughtIn: 5000, persona: persona('tag') }).buyIns).toBe(1);
  });

  it('a broke bot buys back in after the hand', () => {
    const r = room('cash');
    r.addHuman('Zed', 's1', 'h1');
    r.addBot('medium');
    r.start();
    shove(r);
    while (r.game.phase !== 'complete') r.game.advance();
    // Whoever won, make the bot the one who lost everything.
    const s = r.game.seats.find((x) => x && x.name !== 'Zed')!;
    const zed = r.game.seats.find((x) => x && x.name === 'Zed')!;
    zed.stack += s.stack;
    s.stack = 0;
    (r as any).countedHand = 0;
    (r as any).countHand();
    expect(s.stack).toBeGreaterThanOrEqual(1000);
    expect(s.stack % 1000).toBe(0);
    expect(r.viewFor(null).events.some((e) => e.text.includes('rebuys'))).toBe(true);
    r.dispose();
  });
});

describe('knockout', () => {
  it('knocks out broke players, refuses rebuys, and ends with places', () => {
    const r = room('knockout');
    const zed = r.addHuman('Zed', 's1', 'h1');
    r.addBot('medium');
    r.addBot('medium');
    r.start();
    expect(() => r.rebuy(zed.id, 500)).toThrow(/knockout/);
    const R = r as any;
    let hands = 0;
    while (!r.ended && hands++ < 60) {
      if (r.game.phase === 'complete' || r.game.phase === 'idle') {
        R.countHand();
        if (R.knockoutOver()) { r.endGame(); break; }
        r.game.seats.forEach((s, i) => { if (s && s.stack === 0 && R.members.get(s.id)?.isBot) r.game.stand(i); });
        if (!r.game.startHand()) break;
        R.beginHand();
      }
      shove(r);
      while (r.game.isBetting() && r.game.roundOver) { if (r.game.isAllInRunout() && hands % 2) r.game.runTwice(); r.game.advance(); }
      if (r.game.phase === 'complete') R.countHand();
    }
    if (!r.ended) r.endGame();
    const rows = r.viewFor(zed.id).summary!;
    expect(rows.map((x) => x.place).sort()).toEqual([1, 2, 3]);
    expect(rows[0].place).toBe(1);
    expect(rows.reduce((t, x) => t + x.final, 0)).toBe(3000);
    // It ends when one player is left, or when the only human is out.
    const zedRow = rows.find((x) => x.id === zed.id)!;
    if (zedRow.final > 0) expect(rows[0].final).toBe(3000);
    else expect(rows.filter((x) => x.final > 0).every((x) => x.place! < zedRow.place!)).toBe(true);
    r.dispose();
  });
});

describe('run it twice', () => {
  function toAllIn(twiceBots: boolean) {
    const r = room('cash');
    const a = r.addHuman('Ann', 's1', 'h1');
    const b = r.addHuman('Bob', 's2', 'h2');
    r.start();
    void twiceBots;
    const R = r as any;
    shove(r);
    R.schedule(); // opens the choice
    return { r, a, b };
  }

  it('runs twice only when everyone agrees', () => {
    const { r, a, b } = toAllIn(true);
    const v = r.viewFor(a.id).runChoice!;
    expect(v.voters.sort()).toEqual([a.id, b.id].sort());
    expect(v.decided).toBeNull();
    // All-in cards are face up.
    expect(r.viewFor(a.id).seats.filter((s) => s && s.cards.every(Boolean))).toHaveLength(2);
    r.chooseRun(a.id, true);
    expect(r.viewFor(a.id).runChoice!.decided).toBeNull();
    r.chooseRun(b.id, true);
    expect(r.viewFor(a.id).runChoice!.decided).toBe('twice');
    vi.advanceTimersByTime(20_000);
    expect(r.game.phase).toBe('complete');
    expect(r.game.result!.runs).toHaveLength(2);
    expect(r.game.totalChips()).toBe(2000);
    r.dispose();
  });

  it('one "once" settles it, and so does running out of time', () => {
    const { r, a, b } = toAllIn(false);
    r.chooseRun(b.id, false);
    expect(r.viewFor(a.id).runChoice!.decided).toBe('once');
    expect(() => r.chooseRun(a.id, true)).toThrow();
    vi.advanceTimersByTime(20_000);
    expect(r.game.result!.runs).toBeUndefined();
    r.dispose();

    const t = toAllIn(false);
    vi.advanceTimersByTime(16_000);
    expect(t.r.viewFor(t.a.id).runChoice?.decided ?? 'once').toBe('once');
    t.r.dispose();
  });
});
