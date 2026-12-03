import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { HoldemGame } from '@poker/engine';
import { Room, validateSettings } from './rooms';
import { bots } from './bots';
import { ARCHETYPES, describeStyle, nextTilt, randomPersona, type Archetype, type Persona } from './bots/persona';
import type { BotDecision } from './bots/types';

afterEach(() => vi.useRealTimers());

const fixed = (archetype: Archetype): Persona => {
  const traits = { ...ARCHETYPES[archetype].base };
  return { archetype, traits, targetVpip: 0.12 + traits.looseness * 0.55, targetAggression: 0.15 + traits.aggression * 0.7 };
};

describe('personas', () => {
  it('have traits in range, and a table of six gets six styles', () => {
    const taken: Archetype[] = [];
    for (let i = 0; i < 6; i++) {
      const p = randomPersona(Math.random, taken);
      for (const v of Object.values(p.traits)) expect(v >= 0 && v <= 1).toBe(true);
      expect(p.targetVpip).toBeGreaterThan(0.1);
      expect(p.targetVpip).toBeLessThan(0.7);
      taken.push(p.archetype);
    }
    expect(new Set(taken).size).toBe(6);
  });

  it('tilt rises after a big loss, then fades; a rock barely tilts', () => {
    const loss = { net: -600, startStack: 1000, bigBlind: 10, showdown: true, won: false };
    const quiet = { net: 0, startStack: 400, bigBlind: 10, showdown: false, won: false };
    const maniac = nextTilt(0, fixed('maniac'), loss);
    expect(maniac.tilted).toBe(true);
    expect(maniac.tilt).toBeGreaterThan(0.5);
    let t = maniac.tilt;
    for (let i = 0; i < 4; i++) t = nextTilt(t, fixed('maniac'), quiet).tilt;
    expect(t).toBeLessThan(0.15);
    expect(nextTilt(0, fixed('rock'), loss).tilt).toBeLessThan(0.15);
    expect(nextTilt(0.6, fixed('lag'), { ...quiet, won: true }).tilt).toBeCloseTo(0.3);
  });

  it('only flavours voice and near-ties, and tilt never changes decisions', () => {
    const p = fixed('maniac');
    const plain = describeStyle(p, 0, undefined);
    expect(plain).toContain('Your voice');
    expect(plain).toContain('about equally good');
    expect(plain).toContain('the raise or the bigger bet');
    expect(plain).toContain('Never choose a clearly worse play');
    expect(plain).not.toMatch(/target|aim to play|In numbers|So far this game/);
    expect(plain).not.toContain('Mood');
    const tilted = describeStyle(p, 0.6, 'Last hand (#4) you lost 500 chips to Zed.');
    expect(tilted).toContain('Mood: Last hand (#4)');
    expect(tilted).toContain("don't let it change your decisions");
  });
});

function mockIo(sent: string[]) {
  return { to: () => ({ emit: (_e: string, payload: unknown) => sent.push(JSON.stringify(payload)) }) } as unknown as Server;
}

describe('persona secrecy', () => {
  it('is hidden during the game and revealed in the summary', () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const room = new Room(mockIo(sent), 'TESTP', { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
    const human = room.addHuman('Zed', 'sock-1', 'h1');
    room.addBot('medium');
    room.addBot('hard');
    room.start();
    const labels = Object.values(ARCHETYPES).map((a) => a.label);
    const leaks = (s: string) => s.includes('"persona"') || s.includes('archetype') || s.includes('tiltProne');
    expect(sent.some(leaks)).toBe(false);
    expect(leaks(JSON.stringify(room.viewFor(human.id)))).toBe(false);

    room.endGame();
    const rows = room.viewFor(human.id).summary!;
    const botRows = rows.filter((r) => r.isBot);
    expect(botRows).toHaveLength(2);
    for (const r of botRows) expect(labels).toContain(r.persona!.label);
    expect(rows.find((r) => !r.isBot)!.persona).toBeUndefined();
    room.dispose();
  });
});

/** Play many hands of rule bots with fixed personas and measure each style's VPIP and aggression. */
function styleStats(difficulty: 'easy' | 'medium' | 'hard', styles: Archetype[], hands: number) {
  const g = new HoldemGame({ smallBlind: 10, bigBlind: 20, maxSeats: styles.length });
  styles.forEach((_, i) => g.sit(i, `p${i}`, `P${i}`, 2000));
  const personas = styles.map(fixed);
  const st = styles.map(() => ({ vpip: 0, raises: 0, calls: 0 }));
  for (let h = 0; h < hands; h++) {
    g.seats.forEach((s) => { if (s && s.stack < 400) s.stack = 2000; });
    g.startHand();
    const vp = new Set<number>();
    let guard = 0;
    while (g.phase !== 'complete') {
      if (guard++ > 300) throw new Error('stuck');
      if (g.roundOver) { g.advance(); continue; }
      const seat = g.toAct;
      const facing = g.currentBet > g.seats[seat]!.bet;
      const d = bots[difficulty].decide({ game: g, seat, aggressionOf: () => 0.4, persona: personas[seat], tilt: 0 }) as BotDecision;
      if (d.action.type === 'raise') st[seat].raises++;
      if (d.action.type === 'call' && facing) st[seat].calls++;
      if (g.phase === 'preflop' && (d.action.type === 'raise' || (d.action.type === 'call' && facing))) vp.add(seat);
      g.act(seat, d.action);
    }
    vp.forEach((s) => st[s].vpip++);
  }
  return st.map((s) => ({ vpip: s.vpip / hands, aggr: s.raises / Math.max(1, s.raises + s.calls) }));
}

describe('rule bots follow their persona', () => {
  for (const difficulty of ['easy', 'medium', 'hard'] as const) {
    it(`${difficulty}: a maniac plays more hands and more aggressively than a rock`, () => {
      const [maniac, rock] = styleStats(difficulty, ['maniac', 'rock', 'maniac', 'rock'], difficulty === 'hard' ? 120 : 250);
      console.log(difficulty, { maniac, rock });
      expect(maniac.vpip).toBeGreaterThan(rock.vpip);
      expect(maniac.aggr).toBeGreaterThan(rock.aggr);
    }, 120_000);
  }
});

describe('Claude model choice', () => {
  it('accepts the listed models and short names, else falls back to the default', () => {
    const base = { startingStack: 1000, smallBlind: 5, bigBlind: 10 };
    expect(validateSettings({ ...base, claudeModel: 'claude-opus-5-5' }).claudeModel).toBe('claude-opus-5-5');
    expect(validateSettings({ ...base, claudeModel: 'haiku' }).claudeModel).toBe('claude-haiku-5-5');
    expect(validateSettings({ ...base, claudeModel: 'gpt-9' }).claudeModel).toBe('claude-sonnet-5-5');
  });

  it('can be changed in a room and shows in the view', () => {
    vi.useFakeTimers();
    const room = new Room(mockIo([]), 'TESTM', { mode: 'ai', startingStack: 1000, smallBlind: 5, bigBlind: 10, claudeModel: 'claude-fable-5-2' } as any, 'h1');
    const human = room.addHuman('Zed', 'sock-1', 'h1');
    expect(room.viewFor(human.id).claudeModel).toBe('claude-fable-5-2');
    room.setClaudeModel('opus');
    expect(room.viewFor(human.id).claudeModel).toBe('claude-opus-5-5');
    expect(() => room.setClaudeModel('nope')).toThrow();
    room.dispose();
  });
});
