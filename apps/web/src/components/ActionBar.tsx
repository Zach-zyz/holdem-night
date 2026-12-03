import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { raiseName, type Action, type TableView } from '@poker/engine';
import { api } from '../net/socket';
import { formatChips } from './Chips';
import { ChipPile, ChipTop, breakdown, tableDenoms } from './Chip';
import { sound } from '../sound';

/**
 * Betting like at a real table: pick chips from your tray to build the stack you push forward.
 * Pot-size shortcuts fill the stack for you.
 */
export function ActionBar({ view, onBuyIn }: { view: TableView; onBuyIn: () => void }) {
  const legal = view.legal;
  const me = view.seats[view.mySeat];
  const [placed, setPlaced] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const denoms = useMemo(() => tableDenoms(view.smallBlind), [view.smallBlind]);

  // A fresh, empty betting area each time it becomes my turn.
  const turnKey = `${view.handNumber}|${view.phase}|${view.currentBet}|${!!legal}`;
  useEffect(() => {
    setPlaced([]);
    setError('');
  }, [turnKey]);

  const stack = me?.stack ?? 0;
  const myBet = me?.bet ?? 0;
  const amount = placed.reduce((a, b) => a + b, 0);
  const toCall = legal?.callAmount ?? 0;

  // What pushing these chips forward means.
  const intent = useMemo((): { action: Action | null; label: string; hint?: string } => {
    if (!legal) return { action: null, label: '' };
    if (amount === 0) return { action: null, label: 'Add chips', hint: 'Tap chips to build your bet' };
    if (amount >= stack) {
      if (legal.canRaise && stack > toCall) return { action: { type: 'raise', amount: legal.maxRaiseTo }, label: `All-in ${formatChips(stack)}` };
      return { action: { type: 'call' }, label: `All-in ${formatChips(stack)}` };
    }
    if (toCall > 0 && amount === toCall) return { action: { type: 'call' }, label: `Call ${formatChips(amount)}` };
    if (amount < toCall) return { action: null, label: `Call is ${formatChips(toCall)}`, hint: `Add ${formatChips(toCall - amount)} more to call` };
    if (!legal.canRaise) return { action: null, label: 'Raise not allowed', hint: `You can only call ${formatChips(toCall)}` };
    const to = myBet + amount;
    if (to < legal.minRaiseTo) {
      return { action: null, label: `${view.currentBet === 0 ? 'Bet' : `${raiseName(view.betLevel + 1)} to`} ${formatChips(to)}`, hint: `Minimum is ${formatChips(legal.minRaiseTo - myBet)} in chips` };
    }
    return { action: { type: 'raise', amount: to }, label: view.currentBet === 0 ? `Bet ${formatChips(amount)}` : `${raiseName(view.betLevel + 1)} to ${formatChips(to)}` };
  }, [legal, amount, stack, toCall, myBet, view.currentBet, view.betLevel]);

  const presets = useMemo(() => {
    if (!legal || !legal.canRaise) return [];
    const potAfterCall = view.totalPot + legal.callAmount;
    const clamp = (x: number) => Math.round(Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, x)));
    return [
      { label: 'Min', to: legal.minRaiseTo },
      { label: '½ Pot', to: clamp(view.currentBet + potAfterCall / 2) },
      { label: 'Pot', to: clamp(view.currentBet + potAfterCall) },
      { label: 'All-in', to: legal.maxRaiseTo },
    ];
  }, [legal, view.totalPot, view.currentBet]);

  const addChip = (d: number) => {
    if (amount + d > stack) return;
    setPlaced((p) => [...p, d]);
    setError('');
    sound.place();
  };
  const removeChip = (d?: number) => {
    const i = d === undefined ? placed.length - 1 : placed.lastIndexOf(d);
    if (i < 0) return;
    sound.place(0.6);
    setPlaced([...placed.slice(0, i), ...placed.slice(i + 1)]);
  };
  const fillTo = (to: number) => {
    setPlaced(breakdown(to - myBet, denoms).reverse());
    sound.place();
  };

  const send = async (a: Action) => {
    if (busy) return;
    setBusy(true);
    const r = await api.act(a);
    setBusy(false);
    if (!r.ok) setError(r.error ?? 'Action failed');
  };

  // Keyboard shortcuts: F = fold, C = check/call, R = push the chips you've placed.
  useEffect(() => {
    if (!legal) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      if (k === 'f') send({ type: 'fold' });
      else if (k === 'c') send({ type: legal.canCheck ? 'check' : 'call' });
      else if (k === 'r' && intent.action) send(intent.action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!me) return <div className="action-bar muted">Spectating</div>;

  if (view.phase === 'complete' && view.nextVoters.includes(me.id)) return <NextHandBar view={view} />;

  if (me.stack === 0 && (!me.inHand || me.folded) && view.format === 'knockout') {
    const place = view.places[me.id];
    return (
      <div className="action-bar">
        <span className="muted">You're out{place ? ` — ${ordinal(place)} place` : ''}. You can keep watching.</span>
      </div>
    );
  }
  if (me.stack === 0 && (!me.inHand || me.folded)) {
    return (
      <div className="action-bar">
        <span className="muted">You're out of chips.</span>
        <button className="btn primary" onClick={onBuyIn}>Buy chips</button>
      </div>
    );
  }

  if (!legal) {
    const actor = view.toAct >= 0 ? view.seats[view.toAct] : null;
    let msg = '';
    if (view.phase === 'complete') msg = view.nextVoters.length ? 'Waiting for players to start the next hand…' : 'Next hand coming up…';
    else if (me.folded) msg = actor ? `You folded — ${actor.name} to act` : 'You folded';
    else if (actor) msg = actor.isBot ? `${actor.name} is thinking…` : `Waiting for ${actor.name}…`;
    else if (view.phase !== 'idle') msg = 'Dealing…';
    return <div className="action-bar muted">{msg}</div>;
  }

  const counts = new Map<number, number>();
  for (const c of placed) counts.set(c, (counts.get(c) ?? 0) + 1);
  const canPush = legal.canRaise || toCall > 0;

  return (
    <div className="action-bar active">
      {canPush && (
        <div className="bet-builder">
          <div className="tray" role="group" aria-label="Your chips">
            {denoms.map((d) => {
              const n = counts.get(d) ?? 0;
              const disabled = amount + d > stack;
              return (
                <button
                  key={d}
                  className="tray-chip"
                  disabled={disabled}
                  title={`Add a ${d} chip (right-click to take one back)`}
                  onClick={() => addChip(d)}
                  onContextMenu={(e) => { e.preventDefault(); removeChip(d); }}
                >
                  <ChipTop denom={d} />
                  <AnimatePresence>
                    {n > 0 && (
                      <motion.span className="tray-count" key={n} initial={{ scale: 1.5 }} animate={{ scale: 1 }} exit={{ scale: 0 }}>
                        {n}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </button>
              );
            })}
          </div>

          <button className="bet-area" onClick={() => removeChip()} title="Tap to take back the last chip" disabled={!placed.length}>
            {placed.length ? (
              <ChipPile amount={amount} denoms={denoms} perStack={10} maxStacks={6} />
            ) : (
              <span className="muted small">Your bet</span>
            )}
            <span className="bet-total">{formatChips(amount)}</span>
          </button>

          <div className="presets">
            {presets.map((p) => (
              <button key={p.label} className="chip-btn" onClick={() => fillTo(p.to)}>{p.label}</button>
            ))}
            {toCall > 0 && !presets.length && (
              <button className="chip-btn" onClick={() => fillTo(myBet + Math.min(toCall, stack))}>Call amount</button>
            )}
            <button className="chip-btn" disabled={!placed.length} onClick={() => setPlaced([])}>Clear</button>
          </div>
        </div>
      )}

      <div className="buttons">
        <button className="btn fold" disabled={busy} onClick={() => send({ type: 'fold' })}>Fold</button>
        {legal.canCheck ? (
          <button className="btn call" disabled={busy} onClick={() => send({ type: 'check' })}>Check</button>
        ) : (
          <button className="btn call" disabled={busy} onClick={() => send({ type: 'call' })}>
            {legal.callAmount >= me.stack ? 'All-in' : 'Call'} {formatChips(legal.callAmount)}
          </button>
        )}
        {canPush && (
          <button className="btn raise" disabled={busy || !intent.action} onClick={() => intent.action && send(intent.action)}>
            {intent.label}
          </button>
        )}
      </div>
      <div className={`small hint ${error ? 'error' : 'muted'}`}>{error || intent.hint || '\u00a0'}</div>
    </div>
  );
}

/** Between hands: the player decides when the next one is dealt. */
export function NextHandBar({ view }: { view: TableView }) {
  const me = view.seats[view.mySeat]!;
  const ready = view.nextReady.includes(me.id);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState('');
  useEffect(() => {
    if (view.nextDeadline === null) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [view.nextDeadline]);
  const go = async () => {
    if (ready) return;
    const r = await api.nextHand();
    if (!r.ok) setError(r.error ?? 'Could not start the next hand');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = (e.target as HTMLElement).tagName;
      if (t === 'INPUT' || t === 'BUTTON' && e.key === 'Enter') return;
      if (e.key === 'Enter' || e.key.toLowerCase() === 'n') go();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const others = view.nextVoters.filter((id) => id !== me.id);
  const waitingOn = others.filter((id) => !view.nextReady.includes(id)).map((id) => view.seats.find((s) => s?.id === id)?.name).filter(Boolean);
  const secs = view.nextDeadline !== null ? Math.max(0, Math.ceil((view.nextDeadline - now) / 1000)) : null;
  return (
    <div className="action-bar next-bar">
      {ready ? (
        <span className="muted">
          Ready ✓ {waitingOn.length > 0 && <>Waiting for <b>{waitingOn.join(', ')}</b></>}
          {secs !== null && <> · dealing in {secs}s</>}
        </span>
      ) : (
        <>
          {others.length > 0 && view.nextReady.length > 0 && (
            <span className="muted small">
              {view.nextReady.length} of {view.nextVoters.length} ready{secs !== null && <> · dealing in {secs}s</>}
            </span>
          )}
          <motion.button className="btn primary big next-btn" onClick={go} initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}>
            Next hand ▶ <kbd>N</kbd>
          </motion.button>
        </>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

export function ordinal(n: number) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
