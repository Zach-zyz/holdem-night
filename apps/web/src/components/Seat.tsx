import { AnimatePresence, motion } from 'framer-motion';
import type { PublicSeat } from '@poker/engine';
import { Card } from './Card';
import { formatChips } from './Chips';

interface Props {
  seat: PublicSeat;
  me: boolean;
  x: number;
  y: number;
  toCenter: { x: number; y: number };
  handNumber: number;
  dealIndex: number;
  isTurn: boolean;
  deadline: number | null;
  turnSeconds: number;
  blind: 'SB' | 'BB' | null;
  winner: boolean;
  handName: string | null;
  winningCards: string[];
  showdown: boolean;
  /** Total win/loss so far: chips in front of them (plus chips on the way) minus everything they bought. */
  net: number;
  /** Chips bought during this hand, arriving next hand. */
  pending: number;
  /** Keep table talk on screen for seats near the edges. */
  bubbleAlign?: 'left' | 'center' | 'right' | 'side' | 'side-left';
  /** Talk goes under the name plate (side seats below the board, so it never covers the cards). */
  bubbleBelow?: boolean;
  /** This player has the dealer button; the side of the name plate that faces the table centre. */
  dealer?: 'left' | 'right' | 'top' | 'bottom' | null;
}

export function Seat(p: Props) {
  const { seat } = p;
  const out = seat.stack === 0 && !seat.inHand;
  const showCards = seat.inHand && !seat.folded && seat.cards.length > 0;
  const remaining = p.deadline ? Math.max(0, (p.deadline - Date.now()) / 1000) : 0;

  return (
    <div
      className={`seat ${p.me ? 'me' : ''} ${seat.folded || out ? 'folded' : ''} ${p.isTurn ? 'turn' : ''} ${p.winner ? 'winner' : ''}`}
      style={{ left: p.x, top: p.y }}
    >
      <div className="hole">
        <AnimatePresence>
          {showCards &&
            seat.cards.map((c, i) => (
              <motion.div
                key={`${p.handNumber}-${i}`}
                className="hole-card"
                // Deal: fly in from the dealer (table center).
                initial={{ x: p.toCenter.x, y: p.toCenter.y, opacity: 0, rotate: -30, scale: 0.6 }}
                animate={{ x: 0, y: 0, opacity: 1, rotate: (i - 0.5) * (p.me ? 6 : 10), scale: 1 }}
                // Fold / muck: cards slide toward the center, spin and fade.
                exit={{
                  x: p.toCenter.x * 0.7,
                  y: p.toCenter.y * 0.7,
                  rotate: 120 + i * 40,
                  opacity: 0,
                  scale: 0.5,
                  transition: { duration: 0.55, ease: 'easeIn', delay: i * 0.05 },
                }}
                transition={{ type: 'spring', stiffness: 260, damping: 24, delay: p.dealIndex * 0.07 + i * 0.35 }}
              >
                <Card
                  card={c}
                  small={!p.me}
                  highlight={p.showdown && !!c && p.winningCards.includes(c)}
                  dim={p.showdown && !!c && p.winningCards.length > 0 && !p.winningCards.includes(c)}
                />
              </motion.div>
            ))}
        </AnimatePresence>
      </div>

      <div className="plate">
        {p.dealer && (
          <motion.div layoutId="dealer-button" className={`dealer-puck at-${p.dealer}`} title="Dealer" transition={{ type: 'spring', stiffness: 140, damping: 20 }}>
            <span>D</span>
          </motion.div>
        )}
        <div className="avatar-wrap">
          {p.isTurn && p.deadline && (
            <svg className="timer" viewBox="0 0 48 48" key={p.deadline}>
              <circle
                cx="24" cy="24" r="22"
                style={{
                  ['--start' as string]: `${138.2 * (1 - remaining / p.turnSeconds)}`,
                  animationDuration: `${remaining}s`,
                }}
              />
            </svg>
          )}
          <div className={`avatar ${seat.isBot ? 'bot' : ''}`}>{seat.isBot ? '🤖' : seat.name[0]?.toUpperCase()}</div>
        </div>
        <div className="info">
          <div className="name">
            {seat.name}
            {!seat.connected && !seat.isBot && <span className="offline" title="Disconnected">●</span>}
          </div>
          <div className="stack">{out && !p.pending ? 'Out' : formatChips(seat.stack)}</div>
          <div className={`net ${p.net > 0 ? 'up' : p.net < 0 ? 'down' : ''}`} title="Total win/loss this game">
            {p.net > 0 ? '+' : p.net < 0 ? '−' : '±'}{formatChips(Math.abs(p.net))}
            {p.pending > 0 && <span className="pending" title="Bought chips, added next hand"> · +{formatChips(p.pending)} next</span>}
          </div>
        </div>
      </div>

      <div className="tags">
        <AnimatePresence mode="popLayout">
          {/* Checks, calls and bets are shown on the felt; the seat keeps only folds and all-ins. */}
          {(seat.lastAction === 'Fold' || seat.lastAction === 'All-in') && !p.handName && (
            <motion.span
              key={seat.lastAction + p.handNumber}
              className={`tag action ${seat.lastAction.toLowerCase().replace(/[^a-z]/g, '')}`}
              initial={{ opacity: 0, y: 6, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0 }}
            >
              {seat.lastAction}
            </motion.span>
          )}
        </AnimatePresence>
        {p.handName && <span className="tag hand">{p.handName}</span>}
        {p.isTurn && seat.isBot && (
          <span className="thinking" title="Thinking"><i /><i /><i /></span>
        )}
      </div>

      <AnimatePresence>
        {seat.chat && (
          <motion.div className={`bubble ${p.bubbleAlign ?? 'center'} ${p.bubbleBelow ? 'below' : ''}`} initial={{ opacity: 0, scale: 0.8, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0 }}>
            {seat.chat}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
