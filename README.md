# Hold'em Night ♠

A No-Limit Texas Hold'em web app. Play against AI bots, or host a room and share a 5-letter code so friends can join over the internet.

## Features
- **Play vs AI** with 1–5 opponents at four levels:
  - **Easy** – loose and passive, calls too much.
  - **Medium** – hand charts preflop, pot odds postflop.
  - **Hard** – Monte Carlo win odds, position, opponent modeling, balanced bluffs.
  - **Claude** – each decision is made by Claude, which reads the table (position, the hand's action, each opponent's tendencies and past showdowns) and writes down its reasoning. The reasoning stays hidden during the hand; after the hand, press **🧠 Review** to see it street by street. Runs on your Claude subscription or an API key.
- **Multiplayer rooms** for 2–9 players. The host gets a room code and invite link, can fill empty seats with bots, and starts the game.
- Full rules: blinds, min-raise, all-ins, side pots, split pots, and heads-up blind order.
- **Bot personalities**: every bot gets a secret random style (Rock, TAG, LAG, Maniac, Calling Station or Trapper) and can tilt after big losses; the styles are revealed when the game ends.
- **Claude bots play to win**: every Claude bot aims for the most chips over the long run. Its personality only sets its voice and breaks near-ties (a Maniac picks the raise, a Trapper the check-raise, a Rock the fold); tilt shows in what it says, not in what it does. Each one reads table stats on every player, bots included (VPIP, PFR, 3-bet, fold to 3-bet, c-bet, fold to c-bet, showdown %, with sample sizes), and keeps a private notebook on each opponent: up to 4 notes, added after each hand and shown in the hand review. Big decisions (pot over 20 big blinds, or all-in) get more thinking.
- **Two game types**: a **cash table** (rebuy any time; a broke bot buys back in, and Claude bots decide how many buy-ins from their losses and the stacks at the table) or **knockout** (no rebuys; players who lose their chips are out, and the summary shows finishing places).
- **Run it twice**: after an all-in with cards still to come, the players in it can choose to run the board once or twice. Anyone choosing once (or not answering within 15 seconds) means once; if everyone picks twice, the rest of the board is dealt twice and every pot, side pots included, is split in half, one half per board (an odd chip goes to the first run).
- Animations: chips fly to the bet line, into the pot, and to the winner; folded cards spin into the muck; cards are dealt and flip over.
- A 30-second turn timer, reconnect after refresh or network drop, rebuys, sound effects with mute, and keyboard shortcuts (F fold, C check/call, R raise).
- Works on phones and desktops.

## Run locally
```bash
npm install
npm run dev        # web on http://localhost:5173, game server on :3001
```
Friends on the same Wi‑Fi can join at `http://<your-ip>:5173`.

### Claude opponent

**With your Claude subscription (Pro/Max, no API key)** — log in once on the computer that runs the server:
```bash
npm run claude:login     # opens the browser to sign in to claude.ai
npm run claude:status    # check who is logged in
```
The server reaches Claude through the Claude Agent SDK (which runs Claude Code with your login). Each bot decision uses your plan's usage limits. This is for personal use on your own computer: it does not work on a hosted deploy (Render/Docker), and the subscription must not be used to serve other people.

**With an API key** — set `ANTHROPIC_API_KEY`. If it is set, it is used instead of the subscription (works on hosted deploys too).

The Claude model is picked per game when you set it up (Haiku 5.5, Sonnet 5.5, Opus 5.5 or Fable 5.2), and can be changed from the ⚙ menu during the game. `LLM_MODEL` sets the default (Sonnet 5.5 if unset; short names like `opus` work). `LLM_TIMEOUT_MS` (default 45000) is how long a decision may take; after that, or on any error, that decision is made by the Medium bot and the review says so.

## Tests
```bash
npm test           # hand evaluator, betting rules, side pots, chip conservation, bot-vs-bot matches
npm run typecheck
```

## Deploy (to play with friends anywhere)
It runs as a single Node service that serves both the web app and the websocket server.

**Render (free tier):** push this repo to GitHub, then in Render choose *New → Blueprint* and pick the repo (it uses `render.yaml`). You can add `ANTHROPIC_API_KEY` in the dashboard.

**Any Docker host (Fly.io, Railway, a VPS):**
```bash
docker build -t holdem .
docker run -p 3001:3001 -e ANTHROPIC_API_KEY=... holdem
```
The server listens on `$PORT` (default 3001).

Rooms are kept in memory, so restarting the server ends the games in progress.

## Layout
```
packages/engine   game rules: cards, hand evaluator, betting/side pots, equity (shared)
apps/server       Express + Socket.IO, rooms and room codes, turn timer, bots
apps/web          React + Framer Motion client
```

## Voices

Players call their actions out loud ("Check", "Raise", "Three-bet"…), each seat in its own voice.
The clips in `apps/web/public/voices` were made with [Piper](https://github.com/OHF-Voice/piper1-gpl)
using the LibriTTS-R voice model, which is based on the
[LibriTTS-R corpus](https://www.openslr.org/141/) (CC BY 4.0). To remake them, see
`scripts/make-voices.py`. Players can turn voices off in the table's ⚙ menu.

## Accounts

Players can sign up (username + password) to keep their game history and record their own calls
(Check, Call, Bet, Raise, 3-Bet, 4-Bet, All-in, Fold), which the other players hear at the table.
Playing without an account still works.

Data lives in Postgres:
- **On your computer** nothing to set up: an embedded Postgres keeps it in `apps/server/data`.
- **On Render** the disk is wiped on every deploy, so set `DATABASE_URL` to a hosted Postgres.
  A free [Neon](https://neon.tech) database works: create a project, copy its connection string,
  and add it as `DATABASE_URL` in the Render service's Environment settings.
