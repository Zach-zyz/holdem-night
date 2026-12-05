import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { SummaryRow, TableView } from '@poker/engine';
import { AssistReport } from '../components/Charts';
import { formatChips } from '../components/Chips';
import { HandReview } from '../components/HandReview';

const MAX_DISCS = 30;
const PER_COL = 6;

/** Net result drawn as chip columns: gold for winnings, faded red for losses. */
function NetChips({ net, unit, delay }: { net: number; unit: number; delay: number }) {
  const discs = net === 0 ? 0 : Math.min(MAX_DISCS, Math.max(1, Math.round(Math.abs(net) / unit)));
  const cols = Math.ceil(discs / PER_COL);
  return (
    <div className={`net-chips ${net >= 0 ? 'win' : 'loss'}`}>
      {Array.from({ length: cols }, (_, c) => {
        const count = c === cols - 1 ? discs - c * PER_COL : PER_COL;
        return (
          <div key={c} className="tower-col">
            {Array.from({ length: count }, (_, i) => (
              <motion.div
                key={i}
                className="disc"
                initial={{ opacity: 0, y: -14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: delay + (c * PER_COL + i) * 0.025 }}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** A bot's playing style, kept secret during the game and revealed here. */
function PersonaReveal({ persona, delay }: { persona: NonNullable<SummaryRow['persona']>; delay: number }) {
  const bars: [string, number][] = [
    ['Loose', persona.traits.looseness],
    ['Aggressive', persona.traits.aggression],
    ['Bluffs', persona.traits.bluffing],
  ];
  return (
    <motion.div className="persona" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay }}>
      <div className="persona-head">
        <span className={`style-chip ${persona.archetype}`}>{persona.label}</span>
        <span className="muted tiny">{persona.blurb}</span>
        {persona.tiltEvents > 0 && (
          <span className="tilt-tag">😤 Tilted {persona.tiltEvents}× this game</span>
        )}
      </div>
      <div className="trait-bars">
        {bars.map(([name, v]) => (
          <div key={name} className="trait">
            <span>{name}</span>
            <i><motion.b initial={{ width: 0 }} animate={{ width: `${Math.round(v * 100)}%` }} transition={{ delay: delay + 0.15, duration: 0.5 }} /></i>
          </div>
        ))}
      </div>
    </motion.div>
  );
}

export function Summary({ view, onLeave, onPlayAgain }: { view: TableView; onLeave: () => void; onPlayAgain?: () => void }) {
  const rows: SummaryRow[] = view.summary ?? [];
  const myId = view.seats[view.mySeat]?.id;
  const unit = Math.max(1, ...rows.map((r) => Math.abs(r.net))) / MAX_DISCS;
  const me = rows.find((r) => r.id === myId);
  const [reviewing, setReviewing] = useState<number | null>(null);

  return (
    <div className="center-screen">
      <motion.div className="panel summary" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <h2>Game Over</h2>
        {me && (
          <p className={`headline ${me.net > 0 ? 'pos' : me.net < 0 ? 'neg' : ''}`}>
            {me.net > 0 ? `You won ${formatChips(me.net)} chips 🎉` : me.net < 0 ? `You lost ${formatChips(-me.net)} chips` : 'You broke even'}
          </p>
        )}
        <p className="muted small">{view.handNumber} hands played · blinds {view.smallBlind}/{view.bigBlind}</p>

        <div className="summary-list">
          {rows.map((r, i) => (
            <motion.div
              key={r.id}
              className={`summary-row ${r.id === myId ? 'me' : ''}`}
              initial={{ opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.12 }}
            >
              <div className="rank">{r.place !== undefined ? (r.place === 1 ? '🏆' : r.place) : i === 0 && r.net > 0 ? '🏆' : i + 1}</div>
              <div className={`avatar sm ${r.isBot ? 'bot' : ''}`}>{r.isBot ? '🤖' : r.name[0]?.toUpperCase()}</div>
              <div className="who">
                <div className="name">
                  {r.name}
                  {r.id === myId && <em className="muted"> (you)</em>}
                  {r.left && <span className="tag">left</span>}
                </div>
                <div className="muted tiny">
                  Bought {formatChips(r.buyIn)} · Ended with {formatChips(r.final)} · Won {r.handsWon} hand{r.handsWon === 1 ? '' : 's'}
                  {r.biggestPot > 0 && ` · Best pot ${formatChips(r.biggestPot)}`}
                </div>
                {r.persona && <PersonaReveal persona={r.persona} delay={0.5 + i * 0.12} />}
              </div>
              <NetChips net={r.net} unit={unit} delay={0.3 + i * 0.12} />
              <div className={`net ${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : ''}`}>
                {r.net > 0 ? '+' : r.net < 0 ? '−' : ''}{formatChips(Math.abs(r.net))}
              </div>
            </motion.div>
          ))}
        </div>

        {view.assist.report.decisions > 0 && (
          <div className="summary-reviews">
            <div className="section-label">📊 Game assist</div>
            <AssistReport report={view.assist.report} />
          </div>
        )}

        {view.reviewHands.length > 0 && (
          <div className="summary-reviews">
            <div className="section-label">🧠 Claude's reasoning, hand by hand</div>
            <div className="review-chips">
              {view.reviewHands.map((n) => (
                <button key={n} className="chip-btn" onClick={() => setReviewing(n)}>Hand #{n}</button>
              ))}
            </div>
          </div>
        )}

        <div className="row gap center">
          {onPlayAgain && <button className="btn primary" onClick={onPlayAgain}>Play again</button>}
          <button className="btn" onClick={onLeave}>Back to menu</button>
        </div>
      </motion.div>
      <AnimatePresence>
        {reviewing !== null && <HandReview hands={view.reviewHands} start={reviewing} onClose={() => setReviewing(null)} />}
      </AnimatePresence>
    </div>
  );
}
