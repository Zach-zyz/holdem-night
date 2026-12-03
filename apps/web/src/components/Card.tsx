import { motion } from 'framer-motion';

const SUIT: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };

export function Card({ card, small, highlight, dim }: { card: string | null; small?: boolean; highlight?: boolean; dim?: boolean }) {
  const cls = `card ${small ? 'small' : ''} ${highlight ? 'highlight' : ''} ${dim ? 'dim' : ''}`;
  if (!card) return <div className={`${cls} back`} />;
  const rank = card[0] === 'T' ? '10' : card[0];
  const suit = card[1];
  const red = suit === 'h' || suit === 'd';
  return (
    // Keyed by face so a card turned over at showdown flips in.
    <motion.div
      key={card}
      className={`${cls} face ${red ? 'red' : ''}`}
      initial={{ rotateY: 90 }}
      animate={{ rotateY: 0 }}
      transition={{ duration: 0.25 }}
    >
      <span className="rank">{rank}</span>
      <span className="suit-sm">{SUIT[suit]}</span>
      <span className="suit-lg">{SUIT[suit]}</span>
    </motion.div>
  );
}
