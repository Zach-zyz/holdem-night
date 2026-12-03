import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { HoldemGame } from '@poker/engine';
import { Room } from './rooms';
import { describe as describeSpot, positionNames } from './bots/prompt';

afterEach(() => vi.useRealTimers());

function mockIo(sent: string[]) {
  return { to: () => ({ emit: (_e: string, payload: unknown) => sent.push(JSON.stringify(payload)) }) } as unknown as Server;
}

describe('Claude prompt', () => {
  it('names positions for every table size', () => {
    expect(Object.values(positionNames([4, 5]))).toEqual(['BTN/SB', 'BB']);
    expect(Object.values(positionNames([0, 1, 2, 3, 4, 5]))).toEqual(['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO']);
    expect(Object.values(positionNames([0, 1, 2, 3, 4, 5, 6, 7, 8]))).toEqual(['BTN', 'SB', 'BB', 'UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO']);
  });

  it('includes cards, position, history and reads', () => {
    const g = new HoldemGame({ smallBlind: 5, bigBlind: 10, maxSeats: 3 });
    g.sit(0, 'a', 'Ava', 1000);
    g.sit(1, 'b', 'Sam', 1000);
    g.sit(2, 'c', 'Leo', 1000);
    g.startHand();
    const seat = g.toAct;
    const text = describeSpot({
      game: g,
      seat,
      aggressionOf: () => 0.5,
      positions: { 0: 'BTN', 1: 'SB', 2: 'BB' },
      history: [{ street: 'preflop', seat: 1, name: 'Sam', label: 'Posts SB 5', amount: 5 }],
      profileOf: () => ({ handsDealt: 12, voluntary: 0.4, aggression: 0.7, showdowns: ['hand 3: showed Kh Kd (Pair of Kings) after river bet to 80'] }),
      isHuman: (id) => id === 'b',
    });
    expect(text).toContain(`Your hole cards: ${g.seats[seat]!.hole.join(' ')}`);
    expect(text).toContain('Action this hand:');
    expect(text).toContain('Sam (SB) posts sb 5');
    expect(text).toContain('[human]');
    expect(text).toContain('aggression 70%');
    expect(text).toContain('Showdowns: hand 3');
  });
});

describe('Hand review privacy', () => {
  it('keeps Claude thoughts on the server until the hand is over', () => {
    vi.useFakeTimers(); // bots never get to act on their own here
    const sent: string[] = [];
    const room = new Room(mockIo(sent), 'TESTS', { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
    const human = room.addHuman('Zed', 'sock-1', 'h1');
    room.addBot('medium');
    room.addBot('medium');
    room.start();
    const g = room.game;
    const n = g.handNumber;
    const r = room as any;
    const SECRET = 'He is surely bluffing; I will call down light.';

    // First decision of the hand carries a "Claude" thought.
    const first = g.toAct;
    r.applyAction(first, { type: 'call' }, { text: SECRET });

    // Mid-hand: not in any state sent to players, and the review is refused.
    expect(g.phase).not.toBe('complete');
    expect(sent.some((s) => s.includes(SECRET))).toBe(false);
    expect(JSON.stringify(room.viewFor(human.id))).not.toContain(SECRET);
    expect(() => room.handReview(n)).toThrow();
    expect(room.viewFor(human.id).reviewHands).toEqual([]);

    // Play the hand out passively.
    let guard = 0;
    while (g.phase !== 'complete') {
      if (guard++ > 100) throw new Error('stuck');
      if (g.roundOver) { g.advance(); continue; }
      const legal = g.legalActions(g.toAct)!;
      r.applyAction(g.toAct, { type: legal.canCheck ? 'check' : 'call' });
    }
    r.schedule(); // as the server does after every step; this closes the hand's log

    const review = room.handReview(n);
    expect(review.thoughts).toHaveLength(1);
    expect(review.thoughts[0].text).toBe(SECRET);
    expect(review.thoughts[0].hole).toHaveLength(2);
    expect(review.actions[0].label).toMatch(/^Posts SB/);
    expect(review.winners.length).toBeGreaterThan(0);
    expect(room.viewFor(human.id).reviewHands).toEqual([n]);
    room.dispose();
  });
});
