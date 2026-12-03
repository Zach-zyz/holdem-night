import { useState } from 'react';
import { motion } from 'framer-motion';
import type { TableView } from '@poker/engine';
import { api } from '../net/socket';
import { formatChips } from './Chips';

/**
 * Buy more chips: 1–5 buy-ins or a custom amount. Opens by itself when the player is broke (with
 * the option to end the game instead), or any time from the "+ Chips" button.
 */
export function BuyInModal({ view, broke, onClose }: { view: TableView; broke: boolean; onClose: () => void }) {
  const base = view.startingStack;
  const [count, setCount] = useState(1);
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = custom ? Math.round(Number(custom)) : count * base;
  const myId = view.seats[view.mySeat]?.id ?? '';
  const iVoted = view.endVotes.includes(myId);
  const spent = view.buyIns[myId] ?? base;
  const me = view.seats[view.mySeat];
  const pending = view.pendingBuyIns[myId] ?? 0;
  const net = me ? me.stack + me.committed + pending - spent : 0;
  const midHand = !!me && me.inHand && !me.folded && view.phase !== 'idle' && view.phase !== 'complete';

  const buy = async () => {
    if (!(amount >= view.bigBlind)) { setError(`Buy at least ${view.bigBlind} chips`); return; }
    setBusy(true);
    const r = await api.rebuy(amount);
    setBusy(false);
    if (r.ok) onClose();
    else setError(r.error ?? 'Could not buy in');
  };

  return (
    <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div className="panel buyin" initial={{ scale: 0.92, y: 10 }} animate={{ scale: 1, y: 0 }}>
        <h2>{broke ? "You're out of chips" : 'Buy chips'}</h2>
        <p className="muted small">
          {me && !broke && <>You have {formatChips(me.stack)} in front of you. </>}
          Bought so far: {formatChips(spent)} · Total {net >= 0 ? 'up' : 'down'} <b className={net >= 0 ? 'gain' : 'loss'}>{formatChips(Math.abs(net))}</b>
        </p>
        {midHand && <p className="muted small">You're in a hand: the chips are added when the next hand starts.</p>}

        <div className="buyin-options">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              className={`buyin-opt ${!custom && count === n ? 'on' : ''}`}
              onClick={() => { setCount(n); setCustom(''); setError(''); }}
            >
              <div className="buyin-chips">
                {Array.from({ length: n }, (_, c) => (
                  <div key={c} className="tower-col">
                    {Array.from({ length: 6 }, (_, i) => <div key={i} className="disc" />)}
                  </div>
                ))}
              </div>
              <b>{n}×</b>
              <span>{formatChips(n * base)}</span>
            </button>
          ))}
        </div>
        <label className="mini-field">
          <span>Or a custom amount</span>
          <input className="num" type="number" min={view.bigBlind} placeholder={`e.g. ${base * 2}`} value={custom}
            onChange={(e) => { setCustom(e.target.value); setError(''); }} />
        </label>

        <div className="stack">
          <button className="btn primary big" disabled={busy || !(amount > 0)} onClick={buy}>
            Buy {amount > 0 ? formatChips(amount) : ''} chips
          </button>
          {!broke ? (
            <button className="btn ghost" onClick={onClose}>Cancel</button>
          ) : view.mode === 'ai' ? (
            <button className="btn" onClick={() => api.voteEnd(true)}>End game & see results</button>
          ) : (
            <>
              <button className="btn" onClick={() => api.voteEnd(!iVoted)}>
                {iVoted ? 'Cancel my end-game vote' : 'Vote to end the game'}
              </button>
              <button className="btn ghost" onClick={onClose}>Just watch for now</button>
            </>
          )}
        </div>
        {error && <div className="error">{error}</div>}
      </motion.div>
    </motion.div>
  );
}
