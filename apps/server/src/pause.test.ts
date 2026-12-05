import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { Room, RoomManager } from './rooms';

afterEach(() => vi.useRealTimers());
const io = { to: () => ({ emit: () => {} }) } as unknown as Server;

function humans() {
  vi.useFakeTimers();
  const r = new Room(io, 'PAUSE', { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
  const a = r.addHuman('Ann', 's1', 'h1');
  const b = r.addHuman('Bob', 's2', 'h2');
  r.start();
  return { r, a, b };
}

describe('pause', () => {
  it('stops the turn clock and actions, and resumes with the time that was left', () => {
    const { r, a, b } = humans();
    const g = r.game;
    const toAct = g.seats[g.toAct]!.id;
    const left = r.turnDeadline! - Date.now();
    vi.advanceTimersByTime(5_000);
    r.pause(a.id);
    expect(r.viewFor(a.id).paused?.by).toBe('Ann');
    expect(() => r.playerAction(toAct, { type: 'call' })).toThrow(/paused/);
    vi.advanceTimersByTime(10 * 60_000); // a long break: nobody times out
    expect(g.seats[g.toAct]!.id).toBe(toAct);
    expect(g.phase).toBe('preflop');
    r.resume(b.id); // anyone at the table can resume
    expect(r.paused).toBeNull();
    expect(r.turnDeadline! - Date.now()).toBe(left - 5_000);
    r.playerAction(toAct, { type: 'call' });
    expect(g.seats[g.toAct]!.id).not.toBe(toAct);
    r.dispose();
  });

  it('holds a bot that already decided, and plays its move after resume', async () => {
    vi.useFakeTimers();
    const mgr = new RoomManager(io);
    const { room: r, member: me } = mgr.create({ name: 'Zed', mode: 'ai', bots: 2, difficulty: 'medium', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 's1');
    const g = r.game;
    // Let play run until a bot is to act.
    for (let i = 0; i < 20 && g.seats[g.toAct]?.id === me.id; i++) {
      r.playerAction(me.id, { type: g.legalActions(g.toAct)!.canCheck ? 'check' : 'call' });
    }
    const botSeat = g.toAct;
    expect(g.seats[botSeat]!.id).not.toBe(me.id);
    await vi.advanceTimersByTimeAsync(10); // the bot decides, then "thinks"
    r.pause(me.id);
    const actions = g.handNumber + '|' + g.toAct;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.handNumber + '|' + g.toAct).toBe(actions);
    r.resume(me.id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(g.handNumber + '|' + g.toAct).not.toBe(actions);
    r.dispose();
  });

  it('only players at the table can pause, and not before the game starts', () => {
    vi.useFakeTimers();
    const r = new Room(io, 'PAUS2', { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
    const a = r.addHuman('Ann', 's1', 'h1');
    expect(() => r.pause(a.id)).toThrow(/not running/);
    r.addHuman('Bob', 's2', 'h2');
    r.start();
    expect(() => r.pause('stranger')).toThrow();
    r.dispose();
  });
});

describe('a Claude model per bot', () => {
  it('sets models per bot at creation, per bot later, and all at once', async () => {
    vi.useFakeTimers();
    process.env.LLM_PROVIDER = 'mock';
    const mgr = new RoomManager(io);
    const { room: r, member: me } = mgr.create(
      { name: 'Zed', mode: 'ai', bots: 3, difficulty: 'llm', claudeModel: 'claude-sonnet-5-5', botModels: ['claude-haiku-5-5', '', 'opus'], startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any,
      's1',
    );
    const models = () => r.viewFor(me.id).seats.filter((s) => s?.isBot).map((s) => s!.model);
    expect(models()).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
    const second = r.viewFor(me.id).seats.filter((s) => s?.isBot)[1]!;
    r.setBotModel(second.id, 'claude-fable-5-2');
    expect(models()).toEqual(['claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-5']);
    expect(() => r.setBotModel(me.id, 'haiku')).toThrow(/not a Claude bot/);
    expect(() => r.setBotModel(second.id, 'gpt')).toThrow(/Unknown model/);
    r.setClaudeModel('haiku');
    expect(models()).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5', 'claude-haiku-5-5']);
    r.dispose();
    delete process.env.LLM_PROVIDER;
  });
});

describe('game assist', () => {
  it('only for the only human at the table; no turn clock while on', () => {
    vi.useFakeTimers();
    const mgr = new RoomManager(io);
    const { room: r, member: me } = mgr.create({ name: 'Zed', mode: 'ai', bots: 2, difficulty: 'medium', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 's1');
    expect(r.viewFor(me.id).assist).toMatchObject({ available: true, on: false });
    r.setAssist(me.id, true);
    expect(r.viewFor(me.id).assist.on).toBe(true);
    const g = r.game;
    if (g.seats[g.toAct]?.id === me.id) {
      expect(r.turnDeadline).toBeNull();
      vi.advanceTimersByTime(10 * 60_000);
      expect(g.seats[g.toAct]?.id).toBe(me.id); // never timed out
    }
    r.setAssist(me.id, false);
    expect(r.viewFor(me.id).assist.on).toBe(false);
    r.dispose();
  });

  it('a second human switches it off and makes it unavailable', () => {
    const { r, a } = humans();
    expect(r.viewFor(a.id).assist.available).toBe(false);
    expect(() => r.setAssist(a.id, true)).toThrow(/only player/);
    r.dispose();

    vi.useFakeTimers();
    const solo = new Room(io, 'SOLO', { mode: 'human', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
    const ann = solo.addHuman('Ann', 's1', 'h1');
    solo.setAssist(ann.id, true);
    expect(solo.viewFor(ann.id).assist.on).toBe(true);
    solo.addHuman('Bob', 's2', 'h2');
    expect(solo.viewFor(ann.id).assist).toMatchObject({ available: false, on: false });
    solo.dispose();
  });
});

describe('game assist: preflop charts', () => {
  it('shows the chart on your preflop turn and checks what you did', async () => {
    vi.useFakeTimers();
    const mgr = new RoomManager(io);
    const { room: r, member: me } = mgr.create({ name: 'Zed', mode: 'ai', bots: 3, difficulty: 'medium', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 's1');
    r.setAssist(me.id, true);
    const g = r.game;
    // Play hands until it's my turn before the flop.
    for (let i = 0; i < 200 && !(g.phase === 'preflop' && g.seats[g.toAct]?.id === me.id); i++) {
      if (g.seats[g.toAct]?.id === me.id) r.playerAction(me.id, { type: 'fold' });
      else if (g.phase === 'complete') r.readyNext(me.id);
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(g.phase).toBe('preflop');
    const v = r.viewFor(me.id);
    expect(v.assist.preflop).not.toBeNull();
    expect(v.assist.preflop!.hand).toMatch(/^[AKQJT2-9]{2}[so]?$/);
    // "After I act" hides the chart until you've acted.
    r.setAssistMode(me.id, 'after');
    expect(r.viewFor(me.id).assist.preflop).toBeNull();
    r.playerAction(me.id, { type: 'fold' });
    const after = r.viewFor(me.id).assist;
    expect(after.last?.played).toBe('fold');
    if (after.last?.advice.chartId) expect(after.report.decisions).toBe(1);
    r.dispose();
  });
});
