import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { RoomManager } from './rooms';
import { coachSpot, consult, countCombos, runTools, tendencies, type CoachSpot } from './coach';
import { newPlayerStats } from './bots/stats';

afterEach(() => {
  vi.useRealTimers();
  delete process.env.PUBLIC_MODE;
});
const io = { to: () => ({ emit: () => {} }) } as unknown as Server;

const spot: CoachSpot = {
  facts: 'FACTS', numbers: { requiredEquity: 0.25, handName: 'High Card, Ace', handCategory: 0, outs: 9, opponents: 1 },
  hole: ['Ah', 'Kh'], board: ['Qh', '7h', '2c'], pot: 100, toCall: 50, canRaise: true, canCheck: false, bigBlind: 10,
};
const answer = (over = {}) => ({ compute: [], action: 'call', amount: 0, headline: 'Call.', explanation: '- Because.', ...over });

describe('coach conversation', () => {
  it('runs the counts it asks for, then answers', async () => {
    const prompts: string[] = [];
    const ask = vi.fn(async (_s: string, p: string) => {
      prompts.push(p);
      return prompts.length === 1 ? answer({ compute: [{ tool: 'count_combos', range: 'AA, KK', amount: 0 }, { tool: 'bet_math', range: '', amount: 100 }], action: 'none' }) : answer();
    });
    const m = await consult(spot, [], null, 'en', ask);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(prompts[1]).toMatch(/COUNTED FOR YOU/);
    // The student holds Ah Kh: 3 AA and 3 KK combinations are left.
    expect(prompts[1]).toMatch(/count_combos\("AA, KK"\): 6 combinations still possible/);
    expect(prompts[1]).toMatch(/a pure bluff must work 50%/);
    expect(m.card).toEqual({ action: 'call', amount: 0, headline: 'Call.' });
    expect(m.computed).toHaveLength(2);
  });

  it('sends the earlier answer and conversation with a follow-up', async () => {
    let prompt = '';
    const ask = async (_s: string, p: string) => { prompt = p; return answer({ action: 'none', explanation: 'Because of the flush draw.' }); };
    const m = await consult(spot, [{ from: 'coach', text: 'Call it.', card: { action: 'call', amount: 0, headline: 'Call.' } }, { from: 'you', text: 'Why?' }], 'Why not raise?', 'en', ask);
    expect(prompt).toMatch(/CONVERSATION SO FAR:\nCoach: \[call\] Call\.\nCall it\.\nStudent: Why\?/);
    expect(prompt).toMatch(/FOLLOW-UP QUESTION: Why not raise\?/);
    expect(m.card).toBeUndefined();
    expect(m.text).toBe('Because of the flush draw.');
  });

  it('rejects unreadable answers and bad ranges are explained to the coach', async () => {
    await expect(consult(spot, [], null, 'en', async () => ({ nope: 1 }))).rejects.toThrow(/unreadable/);
    expect(runTools(spot, [{ tool: 'count_combos', range: 'sets', amount: 0 }])[0]).toMatch(/couldn't read/);
  });
});

async function myTurn() {
  vi.useFakeTimers();
  process.env.LLM_PROVIDER = 'mock';
  const mgr = new RoomManager(io);
  const { room: r, member: me } = mgr.create({ name: 'Zed', mode: 'ai', bots: 3, difficulty: 'medium', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 's1');
  const g = r.game;
  for (let i = 0; i < 200 && g.seats[g.toAct]?.id !== me.id; i++) {
    if (g.phase === 'complete') r.readyNext(me.id);
    await vi.advanceTimersByTimeAsync(2_000);
  }
  return { r, me, g };
}

describe('table-side reads', () => {
  it('counts combinations with the visible cards removed', () => {
    expect(countCombos('AK', []).total).toBe(16);
    expect(countCombos('AK', ['As']).total).toBe(12);
    expect(countCombos('77', ['7h', '7c']).total).toBe(1);
  });
  it('describes opponents in words, not percentages', () => {
    expect(tendencies(undefined)).toMatch(/no clear read yet/);
    const loose = { ...newPlayerStats(), hands: 30, vpip: 15, pfr: 3, sawFlop: 12, wentToShowdown: 6 };
    const t = tendencies(loose);
    expect(t).toMatch(/plays a lot of hands/);
    expect(t).toMatch(/mostly calls/);
    expect(t).toMatch(/calls down light/);
    expect(t).not.toMatch(/\d+%/);
  });
});

describe('coach in the room', () => {
  it('never sees another player’s cards', async () => {
    const { r, me, g } = await myTurn();
    const seat = g.seatOf(me.id);
    const facts = coachSpot(g, seat, (r as any).current, () => undefined)!.facts;
    expect(facts).toContain(g.seats[seat]!.hole.join(' '));
    expect(facts).toMatch(/How the student has played at this table/);
    // No simulated equities or computed ranges: only what a player could work out.
    expect(facts).not.toMatch(/equity|Range:|of hands:/i);
    if (g.board.length >= 3) expect(facts).toContain(`Flop [${g.board.slice(0, 3).join(' ')}]`);
    for (const [i, p] of g.seats.entries()) {
      if (!p || i === seat) continue;
      for (const c of p.hole) expect(facts).not.toMatch(new RegExp(`\\b${c}\\b`));
    }
    r.dispose();
  });

  it('answers on your turn (mock), keeps the answer for the same spot, and caps follow-ups', async () => {
    const { r, me } = await myTurn();
    expect(() => r.askCoach(me.id)).toThrow(/Turn on the game assist/);
    r.setAssist(me.id, true);
    r.askCoach(me.id);
    expect(r.viewFor(me.id).assist.coach.status).toBe('thinking');
    await vi.advanceTimersByTimeAsync(10);
    let c = r.viewFor(me.id).assist.coach;
    expect(c.status).toBe('ready');
    expect(c.current).toBe(true);
    expect(c.messages[0].card?.headline).toMatch(/\[mock\]/);
    r.askCoach(me.id); // same spot: no new call
    expect(r.viewFor(me.id).assist.coach.messages).toHaveLength(1);
    for (let i = 0; i < 10; i++) {
      r.askCoach(me.id, `Question ${i}?`);
      await vi.advanceTimersByTimeAsync(10);
    }
    c = r.viewFor(me.id).assist.coach;
    expect(c.messages).toHaveLength(21);
    expect(c.questionsLeft).toBe(0);
    expect(() => r.askCoach(me.id, 'One more?')).toThrow(/10 questions/);
    r.dispose();
  });

  it('needs a login on the public site', async () => {
    const { r, me } = await myTurn();
    r.setAssist(me.id, true);
    process.env.PUBLIC_MODE = '1';
    expect(r.viewFor(me.id).assist.coach.reason).toMatch(/Log in/);
    expect(() => r.askCoach(me.id)).toThrow(/Log in/);
    r.dispose();
  });
});

describe('coach model', () => {
  it('each player picks their own coach model; the bots keep theirs', async () => {
    const { r, me } = await myTurn();
    expect(r.viewFor(me.id).assist.coach.model).toBe(r.settings.claudeModel);
    r.setCoachModel(me.id, 'claude-opus-5-5');
    expect(r.viewFor(me.id).assist.coach.model).toBe('claude-opus-5-5');
    expect(r.settings.claudeModel).not.toBe('claude-opus-5-5');
    expect(() => r.setCoachModel(me.id, 'gpt-4')).toThrow(/Unknown model/);
    r.dispose();
  });
});
