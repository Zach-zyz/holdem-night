import { useEffect, useState, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import type { HandReview as Review, HandThought } from '@poker/engine';
import { api } from '../net/socket';
import { formatChips } from './Chips';

const STREETS = [
  { id: 'preflop', title: 'Preflop', cards: 0 },
  { id: 'flop', title: 'Flop', cards: 3 },
  { id: 'turn', title: 'Turn', cards: 4 },
  { id: 'river', title: 'River', cards: 5 },
] as const;

/**
 * Replay of a finished hand: every action street by street, with each Claude bot's private
 * reasoning shown next to the decision it led to. Only finished hands can be opened.
 */
export function HandReview({ hands, start, onClose, footer }: { hands: number[]; start: number; onClose: () => void; footer?: ReactNode }) {
  const [n, setN] = useState(start);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const idx = hands.indexOf(n);

  useEffect(() => {
    let live = true;
    setError('');
    api.handReview(n).then((r) => {
      if (!live) return;
      if (r.ok && r.review) setReview(r.review);
      else setError(r.error ?? 'Could not load this hand');
    });
    return () => { live = false; };
  }, [n]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <motion.div className="overlay review-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div className="panel review" initial={{ scale: 0.95, y: 12 }} animate={{ scale: 1, y: 0 }} onClick={(e) => e.stopPropagation()}>
        <header className="review-head">
          <button className="btn small ghost" disabled={idx <= 0} onClick={() => setN(hands[idx - 1])}>‹</button>
          <div>
            <h2>Hand #{n}</h2>
            <div className="muted small">What Claude was thinking</div>
          </div>
          <button className="btn small ghost" disabled={idx < 0 || idx >= hands.length - 1} onClick={() => setN(hands[idx + 1])}>›</button>
          <button className="btn small ghost close" onClick={onClose} aria-label="Close">✕</button>
        </header>

        {error && <div className="error">{error}</div>}
        {!review && !error && <div className="muted">Loading…</div>}
        {review && review.handNumber === n && <ReviewBody review={review} />}
        {footer && <div className="review-foot">{footer}</div>}
      </motion.div>
    </motion.div>
  );
}

function ReviewBody({ review }: { review: Review }) {
  const pos = new Map(review.players.map((p) => [p.seat, p.position]));
  const claude = new Set(review.players.filter((p) => p.difficulty === 'llm').map((p) => p.seat));
  // Pair each thought with the action it produced, in order.
  const rebuys = review.thoughts.filter((t) => t.label === 'Rebuy');
  const pending = review.thoughts.filter((t) => t.label !== 'Rebuy');
  const takeThought = (seat: number, street: string): HandThought | null => {
    const i = pending.findIndex((t) => t.seat === seat && t.street === street);
    return i < 0 ? null : pending.splice(i, 1)[0];
  };

  return (
    <div className="review-body">
      <div className="muted small">
        Blinds {review.smallBlind}/{review.bigBlind} ·{' '}
        {review.players.map((p, i) => (
          <span key={p.seat}>{i > 0 && ', '}{p.name} <span className="pos">{p.position}</span></span>
        ))}
      </div>

      {rebuys.length > 0 && (
        <section className="review-street">
          <div className="street-head"><b>Before the hand</b></div>
          <ol className="review-actions">
            {rebuys.map((t, i) => (
              <li key={i} className="has-thought">
                <div className="act-line"><span className="who">{t.name}</span><span className="what">Rebuy</span></div>
                <div className="thought"><p>{t.text}</p></div>
              </li>
            ))}
          </ol>
        </section>
      )}

      {STREETS.map((st) => {
        const acts = review.actions.filter((a) => a.street === st.id);
        if (!acts.length) return null;
        return (
          <section key={st.id} className="review-street">
            <div className="street-head">
              <b>{st.title}</b>
              {st.cards > 0 && (
                <div className="mini-board">
                  {review.board.slice(0, st.cards).map((c) => <MiniCard key={c} card={c} />)}
                </div>
              )}
            </div>
            <ol className="review-actions">
              {acts.map((a, i) => {
                const t = claude.has(a.seat) && !a.label.startsWith('Posts') ? takeThought(a.seat, a.street) : null;
                return (
                  <li key={i} className={t ? 'has-thought' : ''}>
                    <div className="act-line">
                      <span className="who">{a.name} <span className="pos">{pos.get(a.seat)}</span></span>
                      <span className="what">{a.label}</span>
                    </div>
                    {t && (
                      <div className={`thought ${t.fallback ? 'fallback' : ''}`}>
                        <div className="thought-cards">
                          {t.hole.map((c) => <MiniCard key={c} card={c} />)}
                        </div>
                        <p>{t.text}</p>
                        {t.note && <div className="thought-note">📝 Note — {t.note}</div>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}

      <section className="review-result">
        {review.board2 && (
          <div className="shown">
            {[review.board, review.board2].map((b, r) => (
              <div key={r} className="shown-row">
                <span>Run {r + 1}</span>
                <span className="mini-board">{b.map((c) => <MiniCard key={c} card={c} />)}</span>
              </div>
            ))}
          </div>
        )}
        {review.winners.map((w) => (
          <div key={w.seat}>🏆 <b>{w.name}</b> wins {formatChips(w.amount)}{w.handName && <span className="muted"> · {w.handName}</span>}</div>
        ))}
        {review.shown.length > 0 && (
          <div className="shown">
            {review.shown.map((s) => (
              <div key={s.seat} className="shown-row">
                <span>{s.name}</span>
                <span className="mini-board">{s.hole.map((c) => <MiniCard key={c} card={c} />)}</span>
                <span className="muted small">{s.handName}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

const SUITS: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };

/** A compact, readable card: rank and suit side by side. */
function MiniCard({ card }: { card: string }) {
  const red = card[1] === 'h' || card[1] === 'd';
  return <span className={`mini-card ${red ? 'red' : ''}`}>{card[0] === 'T' ? '10' : card[0]}{SUITS[card[1]]}</span>;
}
