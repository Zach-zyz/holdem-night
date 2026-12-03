import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { HoldemGame } from '@poker/engine';
import { Room } from './rooms';
import { describe as describeSpot, systemPrompt } from './bots/prompt';
import { decisionEffort } from './bots/llm';
import { formatStats, newPlayerStats } from './bots/stats';

afterEach(() => vi.useRealTimers());
const io = { to: () => ({ emit: () => {} }) } as unknown as Server;

function table(n: number) {
  vi.useFakeTimers(); // bots never act on their own; the test plays every seat
  const r = new Room(io, 'THUD' + n, { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
  r.addHuman('Ann', 's1', 'h1');
  for (let i = 1; i < n; i++) r.addBot('medium');
  r.start();
  return r;
}
const R = (r: Room) => r as any;
const act = (r: Room, a: any) => R(r).applyAction(r.game.toAct, a);
const hud = (r: Room, seat: number) => R(r).members.get(r.game.seats[seat]!.id).hud;

describe('Claude prompt goal', () => {
  it('plays for profit, with personality only as flavour', () => {
    const sys = systemPrompt('en');
    expect(sys).toContain('win as many chips as possible over the long run');
    expect(sys).toContain('never justifies a clearly worse play');
    expect(sys).not.toContain('stay true to the playing style');
    expect(sys).toContain('opponentNote');
  });
});

describe('table stats', () => {
  it('counts opens, 3-bets and folds to 3-bets, for bots and humans alike', () => {
    const r = table(4);
    const opener = r.game.toAct;
    act(r, { type: 'raise', amount: 30 });
    const threeBettor = r.game.toAct;
    act(r, { type: 'raise', amount: 90 });
    while (r.game.toAct !== opener) act(r, { type: 'fold' });
    act(r, { type: 'fold' }); // the opener folds to the 3-bet
    expect(r.game.phase).toBe('complete');
    R(r).schedule();
    const o = hud(r, opener);
    const t = hud(r, threeBettor);
    expect(o).toMatchObject({ hands: 1, vpip: 1, pfr: 1, facedThreeBet: 1, foldedToThreeBet: 1, threeBetSpots: 0 });
    expect(t).toMatchObject({ hands: 1, vpip: 1, pfr: 1, threeBetSpots: 1, threeBets: 1 });
    // Players after the 3-bet faced a 3-bet, not an open: no 3-bet spot for them.
    const others = r.game.seats.map((s, i) => i).filter((i) => r.game.seats[i] && i !== opener && i !== threeBettor);
    for (const i of others) expect(hud(r, i).threeBetSpots).toBe(0);
    // Every player, bot or human, has a profile with stats.
    for (const s of r.game.seats.filter(Boolean)) expect(R(r).profileOf(s!.id).stats.hands).toBe(1);
    r.dispose();
  });

  it('counts c-bets, folds to c-bets, flops seen and showdowns', () => {
    const r = table(2);
    const g = r.game;
    const sb = g.toAct; // heads-up: the button/SB acts first preflop
    act(r, { type: 'raise', amount: 30 });
    act(r, { type: 'call' });
    g.advance(); // flop: the big blind acts first
    act(r, { type: 'check' });
    act(r, { type: 'raise', amount: 40 }); // c-bet
    act(r, { type: 'fold' });
    R(r).schedule();
    const bbSeat = g.seats.findIndex((s, i) => s && i !== sb);
    expect(hud(r, sb)).toMatchObject({ cbetSpots: 1, cbets: 1, sawFlop: 1, wentToShowdown: 0 });
    expect(hud(r, bbSeat)).toMatchObject({ facedCbet: 1, foldedToCbet: 1, sawFlop: 1 });
    r.dispose();

    const r2 = table(2);
    act(r2, { type: 'call' });
    act(r2, { type: 'check' });
    while (r2.game.phase !== 'complete') {
      if (r2.game.roundOver) r2.game.advance();
      else act(r2, { type: 'check' });
    }
    R(r2).schedule();
    const hs = r2.game.seats.filter(Boolean).map((s) => R(r2).members.get(s!.id).hud);
    expect(hs.every((h: any) => h.wentToShowdown === 1 && h.sawFlop === 1)).toBe(true);
    expect(hs.reduce((a: number, h: any) => a + h.wonAtShowdown, 0)).toBeGreaterThanOrEqual(1);
    r2.dispose();
  });

  it('formats with sample sizes, and says when there is too little history', () => {
    expect(formatStats({ ...newPlayerStats(), hands: 3 })).toContain('not enough history');
    const s = { ...newPlayerStats(), hands: 20, vpip: 8, pfr: 5, threeBetSpots: 6, threeBets: 2 };
    expect(formatStats(s)).toBe('20 hands · VPIP 40% · PFR 25% · 3-bet 33% (n=6)');
  });
});

describe('notebook', () => {
  it('stores notes only after the hand, keeps the last 4, and shows them in the prompt', () => {
    const r = table(3);
    const ann = r.game.seats.find((s) => s?.name === 'Ann')!;
    const bot = r.game.seats.find((s) => s && s.name !== 'Ann')!;
    const botMember = R(r).members.get(bot.id);
    for (let i = 1; i <= 6; i++) R(r).pendingNotes.push({ botId: bot.id, targetId: ann.id, note: `note ${i}` });
    expect(botMember.notes?.get(ann.id)).toBeUndefined(); // not while the hand is on
    while (r.game.phase !== 'complete') act(r, { type: 'fold' });
    R(r).schedule();
    expect(botMember.notes.get(ann.id)).toEqual(['note 3', 'note 4', 'note 5', 'note 6']);
    if (r.game.phase === 'complete') { r.game.startHand(); R(r).beginHand(); }

    const text = describeSpot({
      game: r.game, seat: r.game.seats.indexOf(bot), aggressionOf: () => 0.4,
      notesOn: (id: string) => botMember.notes.get(id) ?? [], profileOf: (id: string) => R(r).profileOf(id),
    } as any);
    expect(text).toContain('Your notes on Ann: note 3 | note 4 | note 5 | note 6');
    r.dispose();
  });
});

describe('thinking budget', () => {
  const spot = (stacks: number[], plays: (g: HoldemGame) => void) => {
    const g = new HoldemGame({ smallBlind: 5, bigBlind: 10, maxSeats: stacks.length });
    stacks.forEach((s, i) => g.sit(i, `p${i}`, `P${i}`, s));
    g.startHand();
    plays(g);
    return decisionEffort({ game: g, seat: g.toAct, aggressionOf: () => 0.4 });
  };
  it('thinks harder for big pots and all-in decisions', () => {
    expect(spot([1000, 1000, 1000], () => {})).toBe('low');
    expect(spot([1000, 1000, 1000], (g) => g.act(g.toAct, { type: 'raise', amount: 250 }))).toBe('medium'); // pot > 20 BB
    expect(spot([1000, 150, 1000], (g) => { g.act(g.toAct, { type: 'call' }); })).toBe('low');
    expect(spot([1000, 1000, 1000], (g) => g.act(g.toAct, { type: 'raise', amount: 1000 }))).toBe('medium'); // facing an all-in
  });
});
