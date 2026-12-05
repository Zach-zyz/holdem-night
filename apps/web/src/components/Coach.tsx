import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { CoachMessage, CoachView } from '@poker/engine';
import { api } from '../net/socket';
import { formatChips } from './Chips';

const ACTION_NAMES: Record<string, string> = { fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise to', 'all-in': 'All-in' };

/** Short paragraphs, with "- " lines as a list. */
function Rich({ text }: { text: string }) {
  const blocks: (string | string[])[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const bullet = t.match(/^[-•*]\s+(.*)$/);
    const last = blocks[blocks.length - 1];
    if (bullet) {
      if (Array.isArray(last)) last.push(bullet[1]);
      else blocks.push([bullet[1]]);
    } else blocks.push(t);
  }
  return (
    <>
      {blocks.map((b, i) => (Array.isArray(b) ? <ul key={i}>{b.map((x, j) => <li key={j}>{x}</li>)}</ul> : <p key={i}>{b}</p>))}
    </>
  );
}

function Message({ m }: { m: CoachMessage }) {
  if (m.from === 'you') return <div className="coach-msg you">{m.text}</div>;
  return (
    <div className="coach-msg coach">
      {m.card && (
        <div className="coach-card">
          <div className="label">Coach's recommendation</div>
          <div className="rec">
            <span className={`pill ${m.card.action}`}>{ACTION_NAMES[m.card.action]}{m.card.amount > 0 && m.card.action !== 'call' ? ` ${formatChips(m.card.amount)}` : ''}</span>
            <span className="headline">{m.card.headline}</span>
          </div>
        </div>
      )}
      <Rich text={m.text} />
      {m.computed && m.computed.length > 0 && (
        <details className="computed">
          <summary>What the coach counted</summary>
          <ul>{m.computed.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

const SUGGESTIONS = ['Why not raise bigger?', 'Explain the pot odds', 'What hands am I up against?'];

export function CoachPanel({ coach, onClose }: { coach: CoachView; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const thinking = coach.status === 'thinking';
  const answered = coach.messages.some((m) => m.from === 'coach');

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'smooth' });
  }, [coach.messages.length, thinking]);

  const send = async (text: string) => {
    const t = text.trim();
    if (!t || thinking) return;
    setError('');
    const r = await api.askCoach(t);
    if (!r.ok) setError(r.error ?? 'Could not ask');
    else setQ('');
  };

  return (
    <motion.aside className="coach-panel" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 12 }}>
      <div className="coach-head">
        <span>🎓 Coach{coach.street ? <span className="muted small"> · {coach.street}</span> : null}</span>
        <button className="btn small ghost" onClick={onClose} aria-label="Close">✕</button>
      </div>
      {!coach.current && answered && <div className="coach-note">About an earlier decision. Ask again on your turn for a new one.</div>}
      <div className="coach-body" ref={bodyRef}>
        {coach.messages.map((m, i) => <Message key={i} m={m} />)}
        {thinking && <div className="coach-msg coach thinking"><span className="thinking"><i /><i /><i /></span> Thinking…</div>}
        {coach.status === 'error' && coach.error && <div className="coach-msg error">{coach.error}</div>}
        {!coach.messages.length && !thinking && coach.status !== 'error' && <div className="muted small">Ask the coach on your turn.</div>}
      </div>
      {answered && (
        <form className="coach-ask" onSubmit={(e) => { e.preventDefault(); send(q); }}>
          {coach.messages.length <= 1 && (
            <div className="coach-suggest">
              {SUGGESTIONS.map((s) => <button type="button" key={s} className="chip-btn" disabled={thinking} onClick={() => send(s)}>{s}</button>)}
            </div>
          )}
          <div className="row">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={coach.questionsLeft > 0 ? 'Ask a follow-up…' : 'No questions left on this decision'}
              maxLength={500}
              disabled={thinking || coach.questionsLeft <= 0}
            />
            <button className="btn small primary" disabled={thinking || !q.trim() || coach.questionsLeft <= 0}>Ask</button>
          </div>
          <div className="muted small">{error || `${coach.questionsLeft} question${coach.questionsLeft === 1 ? '' : 's'} left on this decision`}</div>
        </form>
      )}
    </motion.aside>
  );
}

/** The button in the action bar. */
export function AskCoachButton({ coach, onOpen }: { coach: CoachView; onOpen: () => void }) {
  const [error, setError] = useState('');
  const ask = async () => {
    onOpen();
    if (coach.current && coach.status !== 'error') return; // already asked about this spot
    setError('');
    const r = await api.askCoach();
    if (!r.ok) setError(r.error ?? 'Could not ask the coach');
  };
  return (
    <span className="ask-coach">
      <button className="chip-btn coach-btn" onClick={ask} disabled={!coach.available} title={coach.reason ?? 'Ask the coach about this decision'}>
        🎓 {coach.current && coach.status === 'ready' ? 'Coach’s answer' : 'Ask the coach'}
      </button>
      {(error || (!coach.available && coach.reason)) && <span className="muted small">{error || coach.reason}</span>}
    </span>
  );
}
