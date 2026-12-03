import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import type { Action, Difficulty, HandReview } from '@poker/engine';
// Settings from the project's .env (API key, Claude token, model), if there is one.
const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

import { RoomManager, type Room } from './rooms';
import { llmStatus, refreshLlmStatus } from './bots';

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3001);
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, '../../web/dist');

const app = express();
const http = createServer(app);
const io = new Server(http, { cors: { origin: process.env.NODE_ENV === 'production' ? false : '*' } });
const rooms = new RoomManager(io);

app.get('/healthz', (_req, res) => res.send('ok'));
app.get('/api/config', async (req, res) => {
  // Re-check the Claude login when asked (e.g. after the player just logged in), else use the cached result.
  await Promise.race([refreshLlmStatus(req.query.recheck === '1'), new Promise((r) => setTimeout(r, 15000))]);
  const llm = llmStatus();
  res.json({ llmAvailable: llm.available, llm });
});
refreshLlmStatus(); // check the Claude login in the background at start-up
if (existsSync(webDist)) {
  app.use(express.static(webDist));
  app.get('*', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

type Ack = (res: { ok: boolean; error?: string; code?: string; playerId?: string; review?: HandReview }) => void;
const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard', 'llm'];

io.on('connection', (socket) => {
  // Which room/player this socket is acting as.
  let room: Room | null = null;
  let playerId: string | null = null;

  const guard = (ack: Ack | undefined, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      ack?.({ ok: false, error: (e as Error).message });
    }
  };
  const isHost = () => room && playerId && room.hostId === playerId;

  socket.on('createRoom', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (room && playerId) room.leave(playerId);
      const difficulty = DIFFICULTIES.includes(opts?.difficulty) ? opts.difficulty : 'medium';
      const { room: r, member } = rooms.create(
        {
          name: String(opts?.name ?? ''),
          mode: opts?.mode === 'human' ? 'human' : 'ai',
          bots: Number(opts?.bots) || 3,
          difficulty,
          startingStack: Number(opts?.startingStack) || undefined,
          smallBlind: Number(opts?.smallBlind) || undefined,
          bigBlind: Number(opts?.bigBlind) || undefined,
          reasoningLang: opts?.reasoningLang === 'zh' ? 'zh' : 'en',
        },
        socket.id,
      );
      room = r;
      playerId = member.id;
      ack?.({ ok: true, code: r.code, playerId: member.id });
      r.broadcast();
    }),
  );

  socket.on('joinRoom', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      const r = rooms.get(String(opts?.code ?? ''));
      if (!r) throw new Error('Room not found. Check the code and try again.');
      // Reclaim a seat after a refresh/disconnect.
      const reclaimed = opts?.playerId ? r.reconnect(String(opts.playerId), socket.id) : null;
      if (!reclaimed && r.mode === 'ai') throw new Error('That is a private game vs AI.');
      if (room && playerId && (room !== r || reclaimed?.id !== playerId)) room.leave(playerId);
      const member = reclaimed ?? r.addHuman(String(opts?.name ?? ''), socket.id);
      room = r;
      playerId = member.id;
      ack?.({ ok: true, code: r.code, playerId: member.id });
      r.schedule();
    }),
  );

  socket.on('addBot', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !isHost()) throw new Error('Only the host can add bots');
      room.addBot(DIFFICULTIES.includes(opts?.difficulty) ? opts.difficulty : 'medium');
      room.schedule();
      ack?.({ ok: true });
    }),
  );

  socket.on('removeSeat', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !isHost()) throw new Error('Only the host can remove players');
      if (room.started) throw new Error('Game already started');
      const seat = Number(opts?.seat);
      if (room.game.seats[seat]?.id === playerId) throw new Error('You cannot remove yourself');
      room.removeSeat(seat);
      room.schedule();
      ack?.({ ok: true });
    }),
  );

  socket.on('updateSettings', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !isHost()) throw new Error('Only the host can change settings');
      room.updateSettings({
        startingStack: Number(opts?.startingStack) || undefined,
        smallBlind: Number(opts?.smallBlind) || undefined,
        bigBlind: Number(opts?.bigBlind) || undefined,
        reasoningLang: opts?.reasoningLang === 'zh' || opts?.reasoningLang === 'en' ? opts.reasoningLang : room.settings.reasoningLang,
      });
      room.schedule();
      ack?.({ ok: true });
    }),
  );

  socket.on('voteEnd', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.voteEnd(playerId, opts?.want !== false);
      ack?.({ ok: true });
    }),
  );

  socket.on('startGame', (_opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !isHost()) throw new Error('Only the host can start');
      room.start();
      ack?.({ ok: true });
    }),
  );

  socket.on('action', (action: Action, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.playerAction(playerId, { type: action?.type, amount: Number(action?.amount) || undefined });
      ack?.({ ok: true });
    }),
  );

  socket.on('rebuy', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.rebuy(playerId, Number(opts?.amount) || 0);
      ack?.({ ok: true });
    }),
  );

  socket.on('nextHand', (_opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.readyNext(playerId);
      ack?.({ ok: true });
    }),
  );

  socket.on('setReasoningLang', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      if (room.mode === 'human' && !isHost()) throw new Error('Only the host can change this');
      room.setReasoningLang(String(opts?.lang));
      ack?.({ ok: true });
    }),
  );

  socket.on('handReview', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      ack?.({ ok: true, review: room.handReview(Number(opts?.handNumber)) });
    }),
  );

  socket.on('leaveRoom', (_opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (room && playerId) {
        room.leave(playerId);
        if (!room.humans().length) rooms.delete(room.code);
      }
      room = null;
      playerId = null;
      ack?.({ ok: true });
    }),
  );

  socket.on('disconnect', () => {
    const r = room;
    r?.disconnect(socket.id, () => rooms.delete(r.code));
  });
});

http.listen(PORT, () => console.log(`♠ Poker server on http://localhost:${PORT}`));
