import type { BotContext, ReasoningLang } from './types';
import { info } from './util';
import { describeStyle } from './persona';
import { formatStats } from './stats';

const SYSTEM_TEMPLATE = `You play a character at a friendly online No-Limit Texas Hold'em cash table and choose that character's action for the current spot. Your goal is to win as many chips as possible over the long run. Exploit what you know about each opponent: their stats, your notes on them, and how they have played this hand. Stats with a small sample (n) are weak evidence; lean on them more as the sample grows. Think about how the others see you too (your table image).

The character's personality only colours how they talk and, when two options are about equally good, which one they lean toward. It never justifies a clearly worse play. Write handNotes and tableTalk in the character's own voice. Never name or label a style (no "as a tight player…" or "as a maniac…").

Along with the action, write "handNotes": the character's notes on this decision, in {LANG}, first person, 2-5 sentences, like a player explaining a hand to a friend after the session:
- the read on the opponents still in the hand: what they likely hold, and whether their action looks like a bluff or value, based on this hand's action and their profile;
- how the character's hand does against that (made hand, draw, blockers) and the price being offered (pot odds);
- the plan and, for a bet or raise, why this size (e.g. "2/3 pot so worse pairs can still call").
The notes are shown to the other players only after the hand is over, so they may mention the hole cards.

"opponentNote" is your private notebook: when this spot teaches you something useful and lasting about one opponent (a tendency, a bluff or value pattern, how they react to aggression), write it as one short line in {LANG} and put their name in "notePlayer". Mention an opponent's hole cards only if they were shown at a showdown. Otherwise leave both empty.

"tableTalk" is said out loud at the table right now: a short, friendly line (max 12 words) or an empty string. It must not reveal the hole cards. Write it in {LANG}.
"raiseTo" is the total bet for this street when action is "raise" (a bet counts as a raise); otherwise 0.`;

const LANG_NAMES: Record<ReasoningLang, string> = {
  en: 'English',
  zh: 'Simplified Chinese (简体中文; poker terms such as "pot odds" or "c-bet" may stay in English)',
};

/** The system prompt, with handNotes and tableTalk in the chosen language. */
export function systemPrompt(lang: ReasoningLang = 'en'): string {
  return SYSTEM_TEMPLATE.replaceAll('{LANG}', LANG_NAMES[lang] ?? LANG_NAMES.en);
}

const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;

/** Position names for the players dealt into a hand, keyed by seat. */
export function positionNames(seatsFromButton: number[]): Record<number, string> {
  const n = seatsFromButton.length;
  const out: Record<number, string> = {};
  if (n === 2) {
    out[seatsFromButton[0]] = 'BTN/SB';
    out[seatsFromButton[1]] = 'BB';
    return out;
  }
  const rest = n - 3;
  const late = ['UTG+1', 'MP', 'LJ', 'HJ', 'CO'];
  const names = ['BTN', 'SB', 'BB', ...(rest > 0 ? ['UTG', ...late.slice(late.length - (rest - 1))] : [])];
  seatsFromButton.forEach((s, i) => (out[s] = names[i] ?? `Seat ${s + 1}`));
  return out;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The situation as a player would see it: cards, pot, positions, stacks, history, reads. */
export function describe(ctx: BotContext): string {
  const { game, seat } = ctx;
  const { p, legal, pot, bb } = info(ctx);
  const pos = ctx.positions ?? {};
  const lines: string[] = [];
  lines.push(`Hand #${game.handNumber}. No-Limit Hold'em, blinds ${game.config.smallBlind}/${bb}.`);
  lines.push(`Your character is ${p.name}${pos[seat] ? `, in position ${pos[seat]}` : ''}.`);
  if (ctx.persona) lines.push(describeStyle(ctx.persona, ctx.tilt ?? 0, ctx.tiltNote));
  if (ctx.self) lines.push(`Your table image (what the others have seen from you): ${formatStats(ctx.self)}.`);
  lines.push(`Your hole cards: ${p.hole.join(' ')}`);
  lines.push(`Board: ${game.board.length ? game.board.join(' ') : '(none yet)'} — street: ${game.phase}`);
  lines.push(`Pot (including bets on this street): ${pot}. Your stack: ${p.stack}. Your bet this street: ${p.bet}. To call: ${legal.callAmount}.`);
  if (legal.callAmount > 0) lines.push(`Pot odds: you need ${pct(legal.callAmount / (pot + legal.callAmount))} equity to call.`);

  lines.push('', 'Players:');
  game.seats.forEach((s, i) => {
    if (!s || i === seat || (!s.inHand && s.stack === 0)) return;
    const status = !s.inHand ? 'sitting out this hand' : s.folded ? 'folded' : s.allIn ? 'ALL-IN' : 'in the hand';
    let line = `- ${s.name}${pos[i] ? ` (${pos[i]})` : ''}${ctx.isHuman?.(s.id) ? ' [human]' : ''}: stack ${s.stack}, ${status}${s.inHand && !s.folded ? `, bet this street ${s.bet}` : ''}.`;
    const prof = ctx.profileOf?.(s.id);
    if (prof?.stats) {
      line += ` Stats: ${formatStats(prof.stats)}.`;
      if (prof.showdowns.length) line += ` Showdowns: ${prof.showdowns.join('; ')}.`;
    }
    const notes = ctx.notesOn?.(s.id) ?? [];
    if (notes.length) line += ` Your notes on ${s.name}: ${notes.join(' | ')}`;
    lines.push(line);
  });

  const hist = ctx.history ?? [];
  if (hist.length) {
    lines.push('', 'Action this hand:');
    for (const st of STREETS) {
      const acts = hist.filter((a) => a.street === st);
      if (!acts.length) continue;
      lines.push(`${st[0].toUpperCase()}${st.slice(1)}: ${acts.map((a) => `${a.name}${pos[a.seat] ? ` (${pos[a.seat]})` : ''} ${a.label.toLowerCase()}`).join(', ')}`);
    }
  }

  lines.push('', `Your legal options: ${[
    'fold',
    legal.canCheck ? 'check' : null,
    legal.canCall ? `call ${legal.callAmount}` : null,
    legal.canRaise ? `raise to between ${legal.minRaiseTo} and ${legal.maxRaiseTo} (${legal.maxRaiseTo} is all-in)` : null,
  ].filter(Boolean).join('; ')}.`);
  return lines.join('\n');
}

/** JSON schema for the decision. `handNotes` comes first so the read and plan precede the choice. */
export const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    handNotes: { type: 'string', description: "The character's notes on this decision, 2-5 sentences." },
    action: { type: 'string', enum: ['fold', 'check', 'call', 'raise'] },
    raiseTo: { type: 'number', description: 'Total bet for this street when action is raise; 0 otherwise.' },
    tableTalk: { type: 'string', description: 'Short line said out loud, or empty.' },
    notePlayer: { type: 'string', description: 'Opponent the note is about, or empty.' },
    opponentNote: { type: 'string', description: 'One-line note for your notebook, or empty.' },
  },
  required: ['handNotes', 'action', 'raiseTo', 'tableTalk', 'notePlayer', 'opponentNote'],
  additionalProperties: false,
} as const;

export interface RawDecision {
  handNotes: string;
  action: 'fold' | 'check' | 'call' | 'raise';
  raiseTo: number;
  tableTalk: string;
  notePlayer?: string;
  opponentNote?: string;
}

export function isRawDecision(x: unknown): x is RawDecision {
  const d = x as RawDecision;
  return !!d && typeof d.handNotes === 'string' && ['fold', 'check', 'call', 'raise'].includes(d.action) && typeof d.raiseTo === 'number';
}
