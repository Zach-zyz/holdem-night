import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import { memoryDb } from './db';
import { Accounts, type GameRecord } from './accounts';
import { Room } from './rooms';

afterEach(() => vi.useRealTimers());

function wav(bytes = 1000) {
  const b = Buffer.alloc(44 + bytes);
  b.write('RIFF', 0, 'ascii');
  b.write('WAVE', 8, 'ascii');
  return b;
}

describe('accounts', () => {
  it('signs up, logs in, and rejects bad passwords', async () => {
    const a = new Accounts(await memoryDb());
    const { user, token } = await a.signup('Zach_1', 'hunter22');
    expect(user.username).toBe('Zach_1');
    expect(await a.userFor(token)).toEqual(user);
    await expect(a.signup('zach_1', 'another1')).rejects.toThrow(/taken/);
    await expect(a.signup('no', 'hunter22')).rejects.toThrow(/Username/);
    await expect(a.login('ZACH_1', 'wrong-pass')).rejects.toThrow(/Wrong/);
    const again = await a.login('zach_1', 'hunter22');
    expect(again.user.id).toBe(user.id);
    await a.logout(token);
    expect(await a.userFor(token)).toBeNull();
    expect(await a.userFor(again.token)).toEqual(user);
  });

  it('saves recorded calls as WAV only', async () => {
    const a = new Accounts(await memoryDb());
    const { user } = await a.signup('voicey', 'secret12');
    await a.saveVoice(user.id, 'raise', wav());
    await expect(a.saveVoice(user.id, 'raise', Buffer.from('not audio'))).rejects.toThrow(/WAV/);
    await expect(a.saveVoice(user.id, 'dance', wav())).rejects.toThrow(/Unknown/);
    expect(Object.keys(await a.voices(user.id))).toEqual(['raise']);
    expect((await a.voice(user.id, 'raise'))!.length).toBe(1044);
    await a.deleteVoice(user.id, 'raise');
    expect(await a.voices(user.id)).toEqual({});
  });
});

describe('game history', () => {
  it('records a logged-in player\'s game when it ends', async () => {
    vi.useFakeTimers();
    const a = new Accounts(await memoryDb());
    const { user } = await a.signup('player', 'secret12');
    const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
    const room = new Room(io, 'HIST1', { mode: 'ai', startingStack: 1000, smallBlind: 5, bigBlind: 10 } as any, 'h1');
    const saved: Promise<void>[] = [];
    const records: GameRecord[] = [];
    room.onRecord = (uid, r) => { records.push(r); saved.push(a.recordGame(uid, r)); };
    room.addHuman('Player', 'sock', 'h1', { userId: user.id, voice: {} });
    room.addBot('medium');
    room.start();
    room.endGame();
    await Promise.all(saved);
    expect(records).toHaveLength(1);
    expect(records[0].handsPlayed).toBe(1);
    expect(records[0].players.find((p) => p.me)?.name).toBe('Player');
    const h = await a.history(user.id);
    expect(h.totals.games).toBe(1);
    expect(h.games[0].buyIn).toBe(1000);
    expect(h.games[0].finalStack).toBe(1000); // the hand in progress was called off
    room.endGame(); // ending twice doesn't record twice
    expect(records).toHaveLength(1);
    room.dispose();
  });
});
