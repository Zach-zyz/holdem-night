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

import { RoomManager, defaultClaudeModel, type MemberAccount, type Room } from './rooms';
import { openDb } from './db';
import { Accounts, AuthError, VOICE_KEYS, type User } from './accounts';
import { llmStatus, refreshLlmStatus } from './bots';

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3001);
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, '../../web/dist');

const app = express();
const http = createServer(app);
const io = new Server(http, { cors: { origin: process.env.NODE_ENV === 'production' ? false : '*' } });
const rooms = new RoomManager(io);

app.get('/healthz', (_req, res) => res.send('ok'));

// ───────────── Accounts ─────────────
let accounts: Accounts | null = null;
let db: Awaited<ReturnType<typeof openDb>> | null = null;
// Connect in the background so the server is up (and passes the host's health check) even while the
// database is slow or unreachable; accounts switch on once it answers. Retries every 30 s.
async function connectDb() {
  try {
    db = await openDb();
    accounts = new Accounts(db);
    console.log(`[db] accounts stored in ${db.kind === 'postgres' ? 'Postgres (DATABASE_URL)' : 'the local database in ./data'}`);
  } catch (e) {
    console.error('[db] could not open the database, retrying in 30 s:', (e as Error).message);
    setTimeout(connectDb, 30_000).unref();
  }
}
void connectDb();
rooms.onRecord = (userId, record) => {
  accounts?.recordGame(userId, record).catch((e) => console.error('[db] saving a game failed:', e));
};

type Req = express.Request & { user?: User; token?: string };
const bearer = (req: express.Request) => (req.headers.authorization ?? '').replace(/^Bearer /, '');
const needAccounts: express.RequestHandler = (_req, res, next) => {
  if (!accounts) res.status(503).json({ error: 'Accounts are not available on this server' });
  else next();
};
const needUser: express.RequestHandler = async (req: Req, res, next) => {
  const user = await accounts!.userFor(bearer(req)).catch(() => null);
  if (!user) { res.status(401).json({ error: 'Please log in again' }); return; }
  req.user = user;
  req.token = bearer(req);
  next();
};
const handle = (fn: (req: Req, res: express.Response) => Promise<void>): express.RequestHandler => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof AuthError) res.status(400).json({ error: e.message });
    else { console.error(e); res.status(500).json({ error: 'Something went wrong' }); }
  }
};
const json = express.json({ limit: '10kb' });

app.post('/api/auth/signup', needAccounts, json, handle(async (req, res) => {
  res.json(await accounts!.signup(req.body?.username, req.body?.password));
}));
app.post('/api/auth/login', needAccounts, json, handle(async (req, res) => {
  res.json(await accounts!.login(req.body?.username, req.body?.password));
}));
app.post('/api/auth/logout', needAccounts, handle(async (req, res) => {
  await accounts!.logout(bearer(req));
  res.json({ ok: true });
}));
app.get('/api/me', needAccounts, needUser, handle(async (req, res) => {
  res.json({ user: req.user, voices: await accounts!.voices(req.user!.id) });
}));
app.get('/api/me/history', needAccounts, needUser, handle(async (req, res) => {
  res.json(await accounts!.history(req.user!.id));
}));
app.put('/api/me/voices/:key', needAccounts, needUser, express.raw({ type: '*/*', limit: '400kb' }), handle(async (req, res) => {
  await accounts!.saveVoice(req.user!.id, req.params.key, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
  const voices = await accounts!.voices(req.user!.id);
  rooms.updateVoice(req.user!.id, voices);
  res.json({ voices });
}));
app.delete('/api/me/voices/:key', needAccounts, needUser, handle(async (req, res) => {
  await accounts!.deleteVoice(req.user!.id, req.params.key);
  const voices = await accounts!.voices(req.user!.id);
  rooms.updateVoice(req.user!.id, voices);
  res.json({ voices });
}));
// Anyone at a table can hear a player's recorded calls; ?v= changes whenever the player re-records.
app.get('/api/voices/:userId/:key', needAccounts, handle(async (req, res) => {
  if (!(VOICE_KEYS as readonly string[]).includes(req.params.key)) { res.status(404).end(); return; }
  const data = await accounts!.voice(req.params.userId, req.params.key);
  if (!data) { res.status(404).end(); return; }
  res.set('Content-Type', 'audio/wav').set('Cache-Control', 'public, max-age=31536000, immutable').send(data);
}));
app.get('/api/config', async (req, res) => {
  // Re-check the Claude login when asked (e.g. after the player just logged in), else use the cached result.
  await Promise.race([refreshLlmStatus(req.query.recheck === '1'), new Promise((r) => setTimeout(r, 15000))]);
  const llm = llmStatus();
  res.json({ llmAvailable: llm.available, llm, defaultModel: defaultClaudeModel(), accounts: db ? db.kind : null });
});
refreshLlmStatus(); // check the Claude login in the background at start-up
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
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
  // The account this connection is logged in to (sent by the page with 'auth').
  let account: MemberAccount | undefined;
  let authReady: Promise<unknown> = Promise.resolve();
  // Re-read the player's recorded calls when they take a seat: they may have recorded since logging in.
  const freshAccount = async () => {
    await authReady;
    if (account && accounts) account = { ...account, voice: await accounts.voices(account.userId).catch(() => account!.voice) };
  };

  socket.on('auth', (opts: any, ack?: (r: { ok: boolean; user?: User | null }) => void) => {
    authReady = (async () => {
      const user = accounts ? await accounts.userFor(opts?.token).catch(() => null) : null;
      account = user ? { userId: user.id, voice: await accounts!.voices(user.id).catch(() => ({})) } : undefined;
      if (room && playerId) room.setAccount(playerId, account);
      ack?.({ ok: true, user });
    })();
  });

  const guard = (ack: Ack | undefined, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      ack?.({ ok: false, error: (e as Error).message });
    }
  };
  const isHost = () => room && playerId && room.hostId === playerId;

  socket.on('createRoom', async (opts: any, ack?: Ack) => {
    await freshAccount();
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
          claudeModel: opts?.claudeModel,
          botModels: Array.isArray(opts?.botModels) ? opts.botModels.slice(0, 8).map((m: unknown) => (typeof m === 'string' ? m : undefined)) : undefined,
          format: opts?.format === 'knockout' ? 'knockout' : 'cash',
        },
        socket.id,
        account,
      );
      room = r;
      playerId = member.id;
      ack?.({ ok: true, code: r.code, playerId: member.id });
      r.broadcast();
    });
  });

  socket.on('joinRoom', async (opts: any, ack?: Ack) => {
    await freshAccount();
    guard(ack, () => {
      const r = rooms.get(String(opts?.code ?? ''));
      if (!r) throw new Error('Room not found. Check the code and try again.');
      // Reclaim a seat after a refresh/disconnect.
      const reclaimed = opts?.playerId ? r.reconnect(String(opts.playerId), socket.id) : null;
      if (!reclaimed && r.mode === 'ai') throw new Error('That is a private game vs AI.');
      if (room && playerId && (room !== r || reclaimed?.id !== playerId)) room.leave(playerId);
      const member = reclaimed ?? r.addHuman(String(opts?.name ?? ''), socket.id, undefined, account);
      if (reclaimed) r.setAccount(member.id, account);
      room = r;
      playerId = member.id;
      ack?.({ ok: true, code: r.code, playerId: member.id });
      r.schedule();
    });
  });

  socket.on('addBot', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !isHost()) throw new Error('Only the host can add bots');
      room.addBot(DIFFICULTIES.includes(opts?.difficulty) ? opts.difficulty : 'medium', typeof opts?.model === 'string' ? opts.model : undefined);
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
        claudeModel: opts?.claudeModel ?? room.settings.claudeModel,
        format: opts?.format === 'knockout' || opts?.format === 'cash' ? opts.format : room.settings.format,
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

  socket.on('runChoice', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.chooseRun(playerId, opts?.twice === true);
      ack?.({ ok: true });
    }),
  );

  socket.on('setClaudeModel', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      if (room.mode === 'human' && !isHost()) throw new Error('Only the host can change this');
      room.setClaudeModel(String(opts?.model));
      ack?.({ ok: true });
    }),
  );

  socket.on('setBotModel', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      if (room.mode === 'human' && !isHost()) throw new Error('Only the host can change this');
      room.setBotModel(String(opts?.botId), String(opts?.model));
      ack?.({ ok: true });
    }),
  );

  socket.on('setAssist', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.setAssist(playerId, opts?.on === true);
      ack?.({ ok: true });
    }),
  );

  socket.on('setAssistMode', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.setAssistMode(playerId, opts?.mode === 'after' ? 'after' : 'before');
      ack?.({ ok: true });
    }),
  );

  socket.on('setCoachModel', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.setCoachModel(playerId, String(opts?.model ?? ''));
      ack?.({ ok: true });
    }),
  );

  socket.on('askCoach', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      room.askCoach(playerId, typeof opts?.question === 'string' ? opts.question : undefined);
      ack?.({ ok: true });
    }),
  );

  socket.on('pause', (opts: any, ack?: Ack) =>
    guard(ack, () => {
      if (!room || !playerId) throw new Error('Not in a room');
      if (opts?.paused === false) room.resume(playerId);
      else room.pause(playerId);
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

// Close the database cleanly on shutdown (and on dev reloads), so the local copy is never left half-written.
let closing = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    http.close();
    await db?.close().catch(() => {});
    process.exit(0);
  });
}
