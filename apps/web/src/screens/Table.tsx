import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { TableView } from '@poker/engine';
import { Seat } from '../components/Seat';
import { Card } from '../components/Card';
import { formatChips } from '../components/Chips';
import { ChipPile, playerStacks, tableDenoms } from '../components/Chip';
import { ActionBar } from '../components/ActionBar';
import { AssistReport, ChartBrowser } from '../components/Charts';
import { CoachPanel } from '../components/Coach';
import { api, reasoningLangPref, type ReasoningLang } from '../net/socket';
import { ModelPicker, BotModelSelect, coachModelPref } from '../components/ModelPicker';
import { sound } from '../sound';
import { voice, callout } from '../voice';
import { BuyInModal } from '../components/BuyInModal';
import { HandReview } from '../components/HandReview';

type Pt = { x: number; y: number };
interface SlotGeom { seat: Pt; stack: Pt; bet: Pt }
const g = (seat: [number, number], stack: [number, number], bet: [number, number]): SlotGeom => ({
  seat: { x: seat[0], y: seat[1] }, stack: { x: stack[0], y: stack[1] }, bet: { x: bet[0], y: bet[1] },
});
// Per-slot positions in % of the table area. Slot 0 is always "me" (bottom centre).
// A player's own chips sit beside their plate on the rail; bets sit further in, toward the pot.
// Stack and bet points are the bottom-centre of the chip pile.
const WIDE: SlotGeom[] = [
  g([50, 86], [64.5, 90], [39, 75]),
  g([9, 64], [24, 71], [31, 59]),
  g([13, 20], [27.5, 27], [33, 39]),
  g([50, 9], [64.5, 13], [50, 31]),
  g([87, 20], [72.5, 27], [67, 39]),
  g([91, 64], [76, 71], [69, 59]),
];
const TALL: SlotGeom[] = [
  g([50, 87], [78, 96], [50, 75]),
  g([14, 66], [17, 84], [36, 67]),
  g([14, 30], [36, 33], [35, 38]),
  g([50, 11], [79, 15], [50, 29]),
  g([86, 30], [64, 33], [65, 38]),
  g([86, 66], [83, 84], [64, 67]),
];
// A full ring (7–9 players): two bottom corners, two seats on each side, two at the top.
const WIDE9: SlotGeom[] = [
  g([50, 87], [63, 92], [57, 73]),
  g([21, 82], [32, 88], [30, 68]),
  g([7, 52], [8, 71], [20, 54]),
  g([11, 18], [23, 23], [25, 36]),
  g([36, 8], [47, 12], [39, 29]),
  g([64, 8], [75, 12], [61, 29]),
  g([89, 18], [89, 33], [75, 36]),
  g([93, 52], [92, 71], [80, 54]),
  g([79, 82], [90, 89], [70, 68]),
];
const TALL9: SlotGeom[] = [
  g([50, 88], [78, 96], [50, 76]),
  g([12, 72], [12, 87], [30, 71]),
  g([12, 50], [12, 65], [26, 62]),
  g([12, 27], [12, 42], [28, 37]),
  g([33, 10], [33, 26], [39, 31]),
  g([67, 10], [67, 26], [61, 31]),
  g([88, 27], [88, 42], [72, 37]),
  g([88, 50], [88, 65], [74, 62]),
  g([88, 72], [88, 87], [70, 71]),
];
// Which layout slots to use for N players, so the table looks balanced.
const SLOTS: Record<number, number[]> = {
  1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 5], 5: [0, 1, 2, 4, 5], 6: [0, 1, 2, 3, 4, 5],
  7: [0, 1, 2, 4, 5, 7, 8], 8: [0, 1, 2, 3, 4, 5, 7, 8], 9: [0, 1, 2, 3, 4, 5, 6, 7, 8],
};
const CENTER = { x: 50, y: 46 };
const POT = { x: 50, y: 63 };
// Portrait: board and pot sit a little higher, so the side players' bets fit between the board and their seats.
const CENTER_TALL = { x: 50, y: 44 };
const POT_TALL = { x: 50, y: 60 };

interface Flight {
  id: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  amount: number;
  delay: number;
  collect?: boolean;
}

let flightId = 0;

export function Table({ view, onLeave }: { view: TableView; onLeave: () => void }) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [flights, setFlights] = useState<Flight[]>([]);
  const [muted, setMuted] = useState(sound.muted);
  const prevRef = useRef<TableView | null>(null);

  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const n = view.seats.length;
  const mySeat = view.mySeat >= 0 ? view.mySeat : 0;
  const tall = size.h > size.w * 0.95;
  const seatedCount = view.seats.filter(Boolean).length;
  const crowded = seatedCount > 6;
  const layout = crowded ? (tall ? TALL9 : WIDE9) : tall ? TALL : WIDE;
  const px = (p: { x: number; y: number }) => ({ x: (p.x / 100) * size.w, y: (p.y / 100) * size.h });
  const occupied = view.seats
    .map((s, i) => (s ? i : -1))
    .filter((i) => i >= 0)
    .sort((a, b) => ((a - mySeat + n) % n) - ((b - mySeat + n) % n));
  const geom = (seat: number): SlotGeom => {
    const idx = occupied.indexOf(seat);
    if (idx < 0) return { seat: CENTER, stack: CENTER, bet: CENTER };
    return layout[SLOTS[occupied.length][idx]];
  };
  const seatPx = (seat: number) => px(geom(seat).seat);
  const stackPx = (seat: number) => px(geom(seat).stack);
  const betPx = (seat: number) => px(geom(seat).bet);
  /** The side of a seat's name plate that faces the table centre (where its dealer button goes). */
  const innerSide = (seat: number): 'left' | 'right' | 'top' | 'bottom' => {
    const { x, y } = geom(seat).seat;
    const dx = (CENTER.x - x) * size.w, dy = (CENTER.y - y) * size.h;
    if (Math.abs(dx) > Math.abs(dy) * 0.8) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'bottom' : 'top';
  };
  const centerPx = px(tall ? CENTER_TALL : CENTER);
  const potPx = px(tall ? POT_TALL : { x: POT.x, y: 67 });
  const denoms = tableDenoms(view.smallBlind);

  // Load each player's voice clips once they sit down.
  const seatKey = view.seats.map((s) => (s ? s.id : '')).join(',');
  useEffect(() => {
    view.seats.forEach((s, i) => { if (s && i !== view.mySeat) voice.preload(i, s.voice); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seatKey, view.seats.map((s) => JSON.stringify(s?.voice?.keys ?? '')).join()]);

  // Detect state changes and launch chip flights + sounds.
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = view;
    if (!prev || !size.w) return;
    const sameHand = prev.handNumber === view.handNumber;
    const add: Flight[] = [];

    let soundDelay = 0;
    view.seats.forEach((s, i) => {
      if (!s) return;
      const ps = prev.seats[i];
      const prevBet = sameHand && ps ? ps.bet : 0;
      if (s.bet > prevBet) {
        add.push({ id: ++flightId, from: stackPx(i), to: betPx(i), amount: s.bet - prevBet, delay: 0 });
        // A player shoving sounds like the whole stack being pushed in.
        if (sameHand && s.allIn && !ps?.allIn) sound.allIn(soundDelay);
        else sound.bet(s.bet - prevBet, view.bigBlind, soundDelay);
        soundDelay += 0.12;
      }
      if (sameHand && ps && !ps.folded && s.folded) sound.fold();
      if (sameHand && ps && s.lastAction === 'Check' && ps.lastAction !== 'Check') sound.check();
      // Other players call their action out loud, each in their own voice.
      if (sameHand && ps && i !== view.mySeat && s.lastAction && (s.lastAction !== ps.lastAction || s.bet !== ps.bet)) {
        const key = callout(s.lastAction);
        if (key) void voice.say(i, key, s.voice);
      }
    });

    // Bets swept into the pot at the end of a street.
    if (sameHand) {
      prev.seats.forEach((ps, i) => {
        const s = view.seats[i];
        if (ps && ps.bet > 0 && (!s || s.bet === 0))
          add.push({ id: ++flightId, from: betPx(i), to: potPx, amount: ps.bet, delay: 0, collect: true });
      });
      if (add.some((f) => f.collect)) sound.collect();
    }

    // Pot pushed to the winner(s).
    if (view.phase === 'complete' && prev.phase !== 'complete' && view.result) {
      view.result.winners.forEach((w) =>
        add.push({ id: ++flightId, from: potPx, to: stackPx(w.seat), amount: w.amount, delay: 0.7 }),
      );
      const total = view.result.winners.reduce((a, w) => a + w.amount, 0);
      sound.rake(total, view.bigBlind, 0.7);
    }

    if (!sameHand || prev.board.length !== view.board.length) sound.card();
    if (view.toAct === view.mySeat && prev.toAct !== view.mySeat && view.legal) sound.turn();
    if (add.length) setFlights((f) => [...f, ...add]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const result = view.phase === 'complete' ? view.result : null;
  const winners = new Set(result?.winners.map((w) => w.seat) ?? []);
  const winningCards = result?.showdown ? result.winners.flatMap((w) => w.cards) : [];
  const runs = result?.runs ?? null;
  const handNames = new Map(result?.hands.map((h) => [h.seat, h.handName]) ?? []);

  // What a bet in front of a player is: a blind, a call, a bet/raise or an all-in.
  const betKind = (s: NonNullable<TableView['seats'][number]>, i: number) => {
    if (s.allIn) return 'allin';
    const a = s.lastAction;
    if (a === 'Bet') return 'bet';
    if (a === 'Raise') return 'raise';
    if (a && /^\d+-Bet$/.test(a)) return 'raise reraise';
    if (a === 'Call') return 'call';
    return view.phase === 'preflop' && (i === view.sbSeat || i === view.bbSeat) ? 'blind' : 'call';
  };
  const betVerb = (s: NonNullable<TableView['seats'][number]>, i: number) => {
    const k = betKind(s, i);
    if (k === 'allin') return 'All-in';
    if (k === 'blind') return i === view.sbSeat ? 'SB' : 'BB';
    if (k === 'bet' || k.startsWith('raise')) return s.lastAction ?? 'Raise';
    return 'Call';
  };

  // Order seats from small blind for staggered dealing.
  const dealOrder = (seat: number) => ((seat - view.sbSeat + n) % n);

  const me = view.seats[view.mySeat];
  const withChips = view.seats.filter((s) => s && s.stack > 0);
  const broke = !!me && me.stack === 0 && (!me.inHand || me.folded || view.phase === 'complete' || view.phase === 'idle');
  const [buyInDismissed, setBuyInDismissed] = useState(false);
  const [buyInOpen, setBuyInOpen] = useState(false); // opened from the "Buy chips" button at any time
  useEffect(() => { if (!broke) setBuyInDismissed(false); }, [broke]);
  const showBuyIn = (buyInOpen && !!me && !view.ended) || (view.format === 'cash' && broke && !buyInDismissed && (view.phase === 'idle' || view.phase === 'complete' || me!.folded || !me!.inHand));
  const gameOver = view.started && view.phase === 'idle' && withChips.length < 2 && !broke;

  // Ending the game: vs AI it ends at once (after a confirm); with friends everyone must agree.
  const myId = me?.id ?? '';
  const iVoted = view.endVotes.includes(myId);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [reviewing, setReviewing] = useState<number | null>(null);
  const lastReview = view.reviewHands.length ? view.reviewHands[view.reviewHands.length - 1] : null;
  // When a hand with Claude's reasoning ends, open the review straight away (once per hand).
  const autoOpened = useRef(0);
  useEffect(() => {
    if (view.phase !== 'complete' || !view.reviewHands.includes(view.handNumber)) return;
    if (autoOpened.current === view.handNumber) return;
    autoOpened.current = view.handNumber;
    const t = setTimeout(() => setReviewing(view.handNumber), 1400); // let the pot reach the winner first
    return () => clearTimeout(t);
  }, [view.phase, view.handNumber, view.reviewHands]);
  // A new hand closes a review that was opened automatically.
  useEffect(() => { if (view.phase !== 'complete') setReviewing((r) => (r !== null && r === autoOpened.current ? null : r)); }, [view.phase]);
  const canNext = view.phase === 'complete' && !!me && view.nextVoters.includes(me.id);
  const iReady = !!me && view.nextReady.includes(me.id);

  // Settings menu: the language Claude writes its reasoning in.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chart, setChart] = useState<{ id: string | null; hand?: string } | null>(null);
  const [coachOpen, setCoachOpen] = useState(false);
  const [voiceOn, setVoiceOn] = useState(voice.enabled);
  const settingsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!settingsOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !settingsRef.current?.contains(e.target as Node)) setSettingsOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [settingsOpen]);
  const hasClaude = view.seats.some((s) => s?.isBot && s.difficulty === 'llm');
  const canSetLang = view.mode === 'ai' || view.hostId === myId;
  const setLang = (l: ReasoningLang) => { reasoningLangPref.set(l); api.setReasoningLang(l); };
  const voterNames = view.endVotes.map((id) => view.seats.find((s) => s?.id === id)?.name).filter(Boolean);
  const onEndClick = () => {
    if (view.mode === 'ai') setConfirmEnd(true);
    else api.voteEnd(!iVoted);
  };

  return (
    <div className="table-screen">
      <header className="topbar">
        <button className="btn small ghost" onClick={onLeave}>← Leave</button>
        <div className="topbar-mid">
          {view.mode === 'human' && <span className="pill">Room <b>{view.roomCode}</b></span>}
          <span className="pill blinds-pill"><span className="wide-only">Blinds </span>{view.smallBlind}/{view.bigBlind}</span>
          {view.handNumber > 0 && <span className="pill hand-pill">Hand #{view.handNumber}</span>}
        </div>
        <div className="row gap">
          {lastReview !== null && (
            <motion.button
              key={lastReview}
              className="btn small ghost review-btn"
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              onClick={() => setReviewing(lastReview)}
              title={`See what Claude was thinking in hand #${lastReview}`}
            >
              🧠 <span className="label">Review #{lastReview}</span>
            </motion.button>
          )}
          <div className="settings-wrap" ref={settingsRef}>
            <button className="btn small ghost" onClick={() => setSettingsOpen((o) => !o)} title="Settings" aria-expanded={settingsOpen}>⚙</button>
            <AnimatePresence>
              {settingsOpen && (
                <motion.div className="settings-menu" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
                  {me && view.assist.available && (
                    <>
                      <div className="section-label">Game assist</div>
                      <div className="segmented">
                        {[true, false].map((on) => (
                          <button
                            key={String(on)}
                            className={view.assist.on === on ? 'on' : ''}
                            onClick={async () => {
                              const r = await api.setAssist(on);
                              const pref = coachModelPref.get();
                              if (on && r.ok && pref) api.setCoachModel(pref);
                            }}
                          >
                            {on ? 'On' : 'Off'}
                          </button>
                        ))}
                      </div>
                      <div className="muted small">Shows the numbers for each decision (pot odds, outs, board texture) and the preflop chart, and stops your turn clock. Only when you are the only person at the table.</div>
                      {view.assist.on && (
                        <>
                          <div className="section-label">Show the preflop chart</div>
                          <div className="segmented">
                            {(['before', 'after'] as const).map((m) => (
                              <button key={m} className={view.assist.mode === m ? 'on' : ''} onClick={() => api.setAssistMode(m)}>
                                {m === 'before' ? 'Before I act' : 'After I act'}
                              </button>
                            ))}
                          </div>
                          <div className="section-label">Coach model</div>
                          <div className="coach-model">
                            <BotModelSelect value={view.assist.coach.model} onChange={(m) => { coachModelPref.set(m); api.setCoachModel(m); }} />
                          </div>
                          <AssistReport report={view.assist.report} />
                        </>
                      )}
                      <button className="btn small ghost" onClick={() => { setChart({ id: null }); setSettingsOpen(false); }}>📊 Preflop charts</button>
                    </>
                  )}
                  <div className="section-label">Players' voices</div>
                  <div className="segmented">
                    {[true, false].map((on) => (
                      <button key={String(on)} className={voiceOn === on ? 'on' : ''} disabled={!voice.supported} onClick={() => { voice.setEnabled(on); setVoiceOn(on); }}>
                        {on ? 'On' : 'Off'}
                      </button>
                    ))}
                  </div>
                  <div className="muted small">{voice.supported ? 'Each player calls their action out loud in their own voice.' : 'This browser can’t speak.'}</div>
                  {hasClaude && (
                    <>
                      <div className="section-label">Claude's reasoning language</div>
                      <div className="segmented">
                        {(['en', 'zh'] as const).map((l) => (
                          <button key={l} className={view.reasoningLang === l ? 'on' : ''} disabled={!canSetLang} onClick={() => setLang(l)}>
                            {l === 'en' ? 'English' : '中文'}
                          </button>
                        ))}
                      </div>
                      <ModelPicker value={view.claudeModel} disabled={!canSetLang} onChange={(m) => api.setClaudeModel(m)} />
                      <div className="bot-models">
                        {view.seats.filter((s) => s?.isBot && s.difficulty === 'llm').map((s) => (
                          <label key={s!.id} className="bot-model-row">
                            <span>{s!.name}</span>
                            <BotModelSelect value={s!.model ?? view.claudeModel} disabled={!canSetLang} onChange={(m) => api.setBotModel(s!.id, m)} />
                          </label>
                        ))}
                      </div>
                      <div className="muted small">{canSetLang ? 'Changes apply from Claude’s next decision.' : 'Only the host can change these.'}</div>
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          {me && view.started && view.format === 'cash' && (
            <button className="btn small ghost buy-btn" onClick={() => setBuyInOpen(true)} title="Buy more chips">+ Chips</button>
          )}
          <button className={`btn small ${iVoted ? 'primary' : 'ghost'}`} onClick={onEndClick}>
            {view.mode === 'human' && iVoted ? `Cancel end (${view.endVotes.length}/${view.endVoters.length})` : <>End<span className="wide-only"> game</span></>}
          </button>
          {me && view.started && !view.ended && (
            <button className={`btn small ${view.paused ? 'primary' : 'ghost'} pause-btn`} onClick={() => api.pause(!view.paused)} title={view.paused ? 'Resume' : 'Pause the game'}>
              {view.paused ? '▶' : '⏸'}
            </button>
          )}
          <button className="btn small ghost" onClick={() => setMuted(sound.toggle())} title="Sound">{muted ? '🔇' : '🔊'}</button>
        </div>
      </header>

      <AnimatePresence>
        {view.paused && !view.ended && (
          <motion.div className="pause-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="pause-card">
              <div className="pause-icon">⏸</div>
              <h2>Paused</h2>
              <div className="muted">{view.paused.by === me?.name ? 'You paused the game.' : `${view.paused.by} paused the game.`} Every clock is stopped.</div>
              {me && <button className="btn primary big" onClick={() => api.pause(false)}>Resume</button>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {view.mode === 'human' && view.endVotes.length > 0 && (
          <motion.div className="vote-banner" initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <span>
              <b>{voterNames.join(', ')}</b> {voterNames.length === 1 ? 'wants' : 'want'} to end the game ·{' '}
              {view.endVotes.length} of {view.endVoters.length} agreed
            </span>
            {!iVoted && <button className="btn small primary" onClick={() => api.voteEnd(true)}>Agree</button>}
          </motion.div>
        )}
      </AnimatePresence>

      <RunChoice view={view} />
      <Toasts events={view.events} />

      <div className={`table-area ${crowded ? 'crowded' : ''}`} ref={areaRef}>
        <div className="felt">
          <div className="felt-inner" />
        </div>

        {size.w > 0 && (
          <>
            {/* Community cards: one board, or two when an all-in is run twice */}
            <div className={`boards ${view.board2 ? 'two' : ''}`} style={{ left: centerPx.x, top: centerPx.y }}>
              {(view.board2 ? [view.board, view.board2] : [view.board]).map((cards, r) => {
                const win = runs ? runs[r]?.winners.flatMap((w) => w.cards) ?? [] : winningCards;
                return (
                  <div key={r} className="board">
                    {view.board2 && <span className="run-label">Run {r + 1}</span>}
                    {[0, 1, 2, 3, 4].map((i) => {
                      const c = cards[i];
                      return (
                        <div key={i} className="board-slot">
                          <AnimatePresence>
                            {c && (
                              <motion.div
                                key={`${view.handNumber}-${r}-${c}`}
                                initial={{ rotateY: 90, y: -16, opacity: 0 }}
                                animate={{ rotateY: 0, y: 0, opacity: 1 }}
                                exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.3 } }}
                                transition={{ duration: 0.35, delay: i < 3 ? i * 0.12 : 0 }}
                              >
                                <Card card={c} highlight={win.includes(c)} dim={win.length > 0 && !win.includes(c)} />
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {/* Pot */}
            <AnimatePresence>
              {view.totalPot > 0 && view.phase !== 'complete' && (
                <motion.div
                  className="pot"
                  style={{ left: potPx.x, top: potPx.y }}
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.6, transition: { delay: 0.6 } }}
                >
                  {view.pot > 0 && <ChipPile amount={view.pot} denoms={denoms} perStack={12} maxStacks={7} />}
                  <motion.span className="amount pot-amount" key={view.totalPot} initial={{ scale: 1.2 }} animate={{ scale: 1 }}>
                    Pot {formatChips(view.totalPot)}
                  </motion.span>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Bets in front of players */}
            {view.seats.map((s, i) => {
              if (!s || s.bet === 0) return null;
              const p = betPx(i);
              return (
                <motion.div
                  key={`bet-${i}-${view.handNumber}-${view.phase}`}
                  className="bet"
                  style={{ left: p.x, top: p.y }}
                  initial={{ opacity: 0, scale: 0.5 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ delay: 0.35 }}
                >
                  <ChipPile amount={s.bet} denoms={denoms} perStack={10} maxStacks={4} />
                  <motion.span className={`bet-tag ${betKind(s, i).split(' ').map((k) => `is-${k}`).join(' ')}`} key={s.bet} initial={{ y: -4, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.35 }}>
                    <span className="verb">{betVerb(s, i)}</span>
                    <span className="sum">{formatChips(s.bet)}</span>
                  </motion.span>
                </motion.div>
              );
            })}

            {/* Checks, on the felt where a bet would go */}
            {view.seats.map((s, i) => {
              if (!s || s.bet > 0 || s.lastAction !== 'Check' || view.phase === 'complete') return null;
              const p = betPx(i);
              return (
                <motion.div
                  key={`check-${i}-${view.handNumber}-${view.phase}`}
                  className="bet"
                  style={{ left: p.x, top: p.y }}
                  initial={{ opacity: 0, scale: 0.6, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                >
                  <span className="bet-tag is-check"><span className="verb">Check</span><span className="sum">✓</span></span>
                </motion.div>
              );
            })}

            {/* Each player's own chips, on the rail beside their seat */}
            {view.seats.map((s, i) => {
              if (!s || s.stack <= 0) return null;
              const p = stackPx(i);
              return (
                <div key={`stack-${s.id}`} className="player-chips" style={{ left: p.x, top: p.y }} title={`${s.stack.toLocaleString()} chips`}>
                  <ChipPile stacks={playerStacks(s.stack, denoms, view.startingStack)} amount={s.stack} denoms={denoms} maxStacks={6} />
                </div>
              );
            })}

            {/* Seats */}
            {view.seats.map((s, i) => {
              if (!s) return null;
              const p = seatPx(i);
              return (
                <Seat
                  key={s.id}
                  seat={s}
                  me={i === view.mySeat}
                  x={p.x}
                  y={p.y}
                  toCenter={{ x: centerPx.x - p.x, y: centerPx.y - p.y }}
                  handNumber={view.handNumber}
                  dealIndex={dealOrder(i)}
                  isTurn={view.toAct === i}
                  deadline={view.toAct === i ? view.turnDeadline : null}
                  turnSeconds={view.turnSeconds}
                  blind={view.phase === 'preflop' ? (i === view.sbSeat ? 'SB' : i === view.bbSeat ? 'BB' : null) : null}
                  winner={winners.has(i)}
                  handName={result?.showdown ? handNames.get(i) ?? null : null}
                  winningCards={winningCards}
                  showdown={!!result?.showdown}
                  net={s.stack + s.committed + (view.pendingBuyIns[s.id] ?? 0) - (view.buyIns[s.id] ?? view.startingStack)}
                  pending={view.pendingBuyIns[s.id] ?? 0}
                  bubbleAlign={geom(i).seat.y <= 22 ? (geom(i).seat.x > 70 ? 'side-left' : 'side') : geom(i).seat.x > 70 ? 'right' : geom(i).seat.x < 30 ? 'left' : 'center'}
                  bubbleBelow={(geom(i).seat.x > 70 || geom(i).seat.x < 30) && geom(i).seat.y > CENTER.y && geom(i).seat.y < 80}
                  dealer={view.handNumber > 0 && i === view.button ? innerSide(i) : null}
                />
              );
            })}

            {/* Flying chips */}
            {flights.map((f) => (
              <motion.div
                key={f.id}
                className="flight"
                initial={{ left: f.from.x, top: f.from.y, opacity: 0, scale: 0.7 }}
                animate={{ left: f.to.x, top: f.to.y, opacity: [0, 1, 1, 0.9], scale: 1 }}
                transition={{ duration: 0.5, delay: f.delay, ease: [0.3, 0.7, 0.4, 1] }}
                onAnimationComplete={() => setFlights((all) => all.filter((x) => x.id !== f.id))}
              >
                <ChipPile amount={f.amount} denoms={denoms} perStack={8} maxStacks={3} />
              </motion.div>
            ))}

            {/* Result banner */}
            <AnimatePresence>
              {result && (
                <motion.div
                  className="result-banner"
                  style={{ left: centerPx.x, top: centerPx.y - size.h * (view.board2 ? 0.255 : 0.16) }}
                  initial={{ opacity: 0, y: 10, scale: 0.9 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ delay: 0.5 }}
                >
                  {(runs ?? [{ winners: result.winners }]).map((run, r) => (
                    <div key={r}>
                      {runs && <span className="muted">Run {r + 1}: </span>}
                      {run.winners.map((w, k) => {
                        const name = w.seat === view.mySeat ? 'You' : view.seats[w.seat]?.name ?? 'Player';
                        return (
                          <span key={w.seat}>
                            {k > 0 && ' · '}
                            <b>{name}</b> {w.seat === view.mySeat ? 'win' : 'wins'} {formatChips(w.amount)}
                            {w.handName && <span className="muted"> · {w.handName}</span>}
                          </span>
                        );
                      })}
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </>
        )}

        {/* Game over */}
        <AnimatePresence>
          {gameOver && (
            <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              <motion.div className="panel" initial={{ scale: 0.9 }} animate={{ scale: 1 }}>
                {withChips.length === 1 && withChips[0]!.seat === view.mySeat ? (
                  <>
                    <h2>🏆 You won the table!</h2>
                    <p className="muted">All {formatChips(withChips[0]!.stack)} chips are yours.</p>
                  </>
) : (
                  <>
                    <h2>Waiting for players</h2>
                    <p className="muted">At least two players with chips are needed.</p>
                  </>
                )}
                <div className="stack">
                  <button className="btn primary" onClick={() => api.voteEnd(true)}>
                    {view.mode === 'ai' ? 'End game & see results' : iVoted ? 'Waiting for others…' : 'Vote to end & see results'}
                  </button>
                  <button className="btn" onClick={onLeave}>Leave table</button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <ActionBar view={view} onBuyIn={() => setBuyInDismissed(false)} onOpenChart={(id, hand) => setChart({ id, hand })} onOpenCoach={() => setCoachOpen(true)} />
      <AnimatePresence>
        {coachOpen && view.assist.on && <CoachPanel coach={view.assist.coach} onClose={() => setCoachOpen(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {chart && <ChartBrowser startId={chart.id} highlight={chart.hand} onClose={() => setChart(null)} />}
      </AnimatePresence>

      <AnimatePresence>
        {reviewing !== null && (
          <HandReview
            key="review"
            hands={view.reviewHands}
            start={reviewing}
            onClose={() => setReviewing(null)}
            footer={canNext && (
              <button className="btn primary" disabled={iReady} onClick={() => { setReviewing(null); api.nextHand(); }}>
                {iReady ? 'Ready ✓ — waiting for others' : 'Next hand ▶'}
              </button>
            )}
          />
        )}
        {showBuyIn && <BuyInModal key="buyin" view={view} broke={broke} onClose={() => { setBuyInOpen(false); if (broke) setBuyInDismissed(true); }} />}
        {confirmEnd && (
          <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div className="panel" initial={{ scale: 0.92 }} animate={{ scale: 1 }}>
              <h2>End the game?</h2>
              <p className="muted small">Any hand in progress is called off and bets go back to their owners. You'll see everyone's results.</p>
              <div className="stack">
                <button className="btn primary" onClick={() => { setConfirmEnd(false); api.voteEnd(true); }}>End game & see results</button>
                <button className="btn" onClick={() => setConfirmEnd(false)}>Keep playing</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** After an all-in: run the board once or twice. Anyone saying once makes it once. */
function RunChoice({ view }: { view: TableView }) {
  const rc = view.runChoice;
  const me = view.seats[view.mySeat];
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!rc || rc.decided) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [rc]);
  if (!rc || view.phase === 'complete') return null;
  const nameOf = (id: string) => (id === me?.id ? 'You' : view.seats.find((s) => s?.id === id)?.name ?? 'Player');
  const mine = me ? rc.votes[me.id] : undefined;
  const canVote = !!me && rc.voters.includes(me.id) && !mine && !rc.decided;
  const onceBy = rc.voters.filter((id) => rc.votes[id] === 'once').map(nameOf);
  return (
    <AnimatePresence>
      <motion.div className={`run-choice ${rc.decided ?? 'open'}`} initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}>
        {rc.decided ? (
          <span>
            {rc.decided === 'twice' ? <><b>Running it twice</b> — half of each pot goes to each board</> : <><b>Running it once</b>{onceBy.length ? ` (${onceBy.join(', ')} chose once)` : ' (no answer in time)'}</>}
          </span>
        ) : (
          <>
            <span>
              <b>All in!</b> Run it once or twice?{' '}
              <span className="muted">
                {rc.voters.map((id) => `${nameOf(id)}: ${rc.votes[id] ?? '…'}`).join(' · ')} · {Math.max(0, Math.ceil((rc.deadline - now) / 1000))}s
              </span>
            </span>
            {canVote && (
              <span className="row gap">
                <button className="btn small" onClick={() => api.runChoice(false)}>Once</button>
                <button className="btn small primary" onClick={() => api.runChoice(true)}>Twice</button>
              </span>
            )}
          </>
        )}
      </motion.div>
    </AnimatePresence>
  );
}

/** Table news (rebuys, knockouts) for a few seconds each. */
function Toasts({ events }: { events: TableView['events'] }) {
  const [shown, setShown] = useState<TableView['events']>([]);
  const seen = useRef(new Set<number>());
  useEffect(() => {
    const fresh = events.filter((e) => !seen.current.has(e.id));
    if (!fresh.length) return;
    fresh.forEach((e) => seen.current.add(e.id));
    setShown((s) => [...s, ...fresh]);
    const t = setTimeout(() => setShown((s) => s.filter((e) => !fresh.includes(e))), 5000);
    return () => clearTimeout(t);
  }, [events]);
  return (
    <div className="toasts">
      <AnimatePresence>
        {shown.map((e) => (
          <motion.div key={e.id} className="toast" initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {e.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
