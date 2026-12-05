// The game-assist coach: it teaches the student to think like a professional player.
// It gets only what a player at the table could see or work out in their head: no simulated equities
// and no computed ranges. It only ever sees the student's own cards, the board, public actions,
// showdowns everyone saw, and reads on how each opponent plays.

import { z } from 'zod';
import {
  HAND_CLASSES, preflopAdvice, rangeFromText, spotFacts,
  type CoachCard, type CoachMessage, type HandReview, type HoldemGame, type PreflopSpotInput,
} from '@poker/engine';
import { askApi } from './bots/providers/api';
import { askSubscription } from './bots/providers/subscription';
import { llmStatus } from './bots/llm';
import type { PlayerStats } from './bots/stats';
import type { ReasoningLang } from './bots/types';

/** Questions a player can ask about one decision, after the first answer. */
export const COACH_MAX_QUESTIONS = 10;

export interface CoachNumbers {
  requiredEquity: number | null;
  /** The student's made hand (postflop), and outs to improve. */
  handName: string | null;
  handCategory: number | null;
  outs: number;
  opponents: number;
}

/** What the coach knows about a decision: fixed when the player first asks. */
export interface CoachSpot {
  facts: string;
  numbers: CoachNumbers;
  hole: string[];
  board: string[];
  /** Pot including the bets on this street, and what calling costs. */
  pot: number;
  toCall: number;
  canRaise: boolean;
  canCheck: boolean;
  bigBlind: number;
}

type LogAction = HandReview['actions'][number];

/** Voluntary preflop actions from a hand log, as the chart code wants them. */
export function preflopActions(log: HandReview, bigBlind: number): PreflopSpotInput['actions'] {
  let top = bigBlind;
  const out: PreflopSpotInput['actions'] = [];
  for (const a of log.actions) {
    if (a.street !== 'preflop' || a.label.startsWith('Posts')) continue;
    const allIn = a.label.startsWith('All-in');
    const kind = a.label === 'Fold' ? 'fold' : a.label === 'Check' ? 'check' : a.label.startsWith('Call') ? 'call' : allIn && a.amount <= top ? 'call' : 'raise';
    if (kind === 'raise') top = a.amount;
    out.push({ seat: a.seat, kind, allIn });
  }
  return out;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;

/**
 * How a player plays, in the words a pro would keep in their head ("plays a lot of hands, rarely
 * folds to c-bets"), not as percentages.
 */
export function tendencies(s: PlayerStats | undefined): string {
  if (!s || s.hands < 8) return `only ${s?.hands ?? 0} hands seen, no clear read yet`;
  const out: string[] = [];
  const vpip = s.vpip / s.hands, pfr = s.pfr / s.hands;
  out.push(vpip > 0.4 ? 'plays a lot of hands' : vpip < 0.18 ? 'plays few hands' : 'plays a normal number of hands');
  if (s.vpip >= 4) {
    if (pfr / vpip < 0.4) out.push('mostly calls rather than raises before the flop');
    else if (pfr / vpip > 0.75) out.push('usually comes in raising');
  }
  if (s.threeBetSpots >= 5) {
    const r = s.threeBets / s.threeBetSpots;
    if (r > 0.12) out.push('3-bets often');
    else if (r < 0.04) out.push('rarely 3-bets');
  }
  if (s.facedThreeBet >= 4) {
    const r = s.foldedToThreeBet / s.facedThreeBet;
    if (r > 0.65) out.push('often gives up when 3-bet');
    else if (r < 0.35) out.push('rarely folds to a 3-bet');
  }
  if (s.cbetSpots >= 4) {
    const r = s.cbets / s.cbetSpots;
    if (r > 0.7) out.push('bets most flops after raising preflop');
    else if (r < 0.4) out.push('often checks the flop after raising preflop');
  }
  if (s.facedCbet >= 4) {
    const r = s.foldedToCbet / s.facedCbet;
    if (r > 0.6) out.push('folds to flop bets a lot');
    else if (r < 0.3) out.push('hard to push off a hand after the flop');
  }
  if (s.sawFlop >= 8) {
    const r = s.wentToShowdown / s.sawFlop;
    if (r > 0.35) out.push('goes to showdown a lot (calls down light)');
    else if (r < 0.2) out.push('rarely goes to showdown');
  }
  return `${out.join('; ')} (over ${s.hands} hands)`;
}

/** The facts for the coach, from the student's point of view. Never includes another player's hidden cards. */
export function coachSpot(
  game: HoldemGame,
  seat: number,
  log: HandReview,
  hudOf: (id: string) => PlayerStats | undefined,
  showdownsOf: (id: string) => string[] = () => [],
): CoachSpot | null {
  const me = game.seats[seat];
  const legal = game.legalActions(seat);
  if (!me || !legal || me.hole.length < 2) return null;
  const bb = game.config.bigBlind;
  const bets = game.seats.reduce((s, p) => s + (p?.bet ?? 0), 0);
  const pot = game.pot + bets;
  const pos = Object.fromEntries(log.players.map((p) => [p.seat, p.position]));
  const fromButton = log.players.map((p) => p.seat);
  const stacks = Object.fromEntries(log.players.map((p) => [p.seat, p.startStack]));
  const spotBase = { fromButton, actions: preflopActions(log, bb), stacks, bigBlind: bb };
  const f = spotFacts({ hole: me.hole, board: game.board, pot, toCall: legal.callAmount, stack: me.stack });
  const live = game.seats.map((p, i) => ({ p, i })).filter(({ p, i }) => p && i !== seat && p.inHand && !p.folded);

  const L: string[] = [];
  L.push(`Hand #${game.handNumber}. No-Limit Hold'em, blinds ${game.config.smallBlind}/${bb}. Street: ${game.phase}.`);
  L.push(`The student (${me.name}) is ${pos[seat] ?? 'seated'}, holding ${me.hole.join(' ')}.`);
  // Who acts last after the flop: SB, BB, … BTN (heads-up, the big blind acts first).
  const hu = fromButton.length === 2;
  const rank = (x: number) => (hu ? (fromButton.indexOf(x) === 0 ? 1 : 0) : fromButton.indexOf(x) === 0 ? fromButton.length : fromButton.indexOf(x));
  if (live.length) {
    const behind = live.filter(({ i }) => rank(i) > rank(seat)).map(({ p }) => p!.name);
    L.push(behind.length ? `Postflop the student is out of position: ${behind.join(', ')} act${behind.length === 1 ? 's' : ''} after them.` : 'Postflop the student is in position: they act last.');
  }
  L.push(`How the student has played at this table (what opponents have seen): ${tendencies(hudOf(me.id))}.`);
  L.push(`Board: ${game.board.length ? game.board.join(' ') : '(none yet)'}`);
  L.push(`Pot including this street's bets: ${pot} (${(pot / bb).toFixed(1)}bb). Student's stack: ${me.stack} (${(me.stack / bb).toFixed(0)}bb). To call: ${legal.callAmount}.`);
  L.push(`Legal options: ${['fold', legal.canCheck ? 'check' : null, legal.canCall ? `call ${legal.callAmount}` : null, legal.canRaise ? `${game.currentBet === 0 ? 'bet' : 'raise'} to between ${legal.minRaiseTo} and ${legal.maxRaiseTo} (${legal.maxRaiseTo} is all-in)` : null].filter(Boolean).join('; ')}.`);

  L.push('', 'WHAT A PLAYER CAN WORK OUT AT THE TABLE (checked by code, so they are right):');
  if (f.requiredEquity !== null) L.push(`- Pot odds: calling ${f.toCall} into ${f.pot} means winning at least ${pct(f.requiredEquity)} of the time.`);
  L.push(`- Stack-to-pot ratio: ${f.spr.toFixed(1)}.`);
  if (f.hand) L.push(`- Student's hand now: ${f.hand.name}.`);
  if (f.draws.length) L.push(`- Draws: ${f.draws.map((d) => `${d.name} (${d.outs} outs)`).join(', ')}; ${f.outs} outs in all, about ${pct(f.hitChance ?? 0)} ${f.street === 'flop' ? 'by the river (outs × 4)' : 'on the river (outs × 2)'}.`);
  if (f.texture) L.push(`- Board texture: ${f.texture.wetness} (${f.texture.tags.join(', ')}).`);
  if (game.phase === 'preflop') {
    const adv = preflopAdvice({ ...spotBase, hero: seat, hole: me.hole });
    if (adv.freq && adv.labels) {
      L.push(`- Standard preflop chart (${adv.source}, what a well-studied player knows), ${adv.spot}: ${adv.hand} → ${adv.labels.raise} ${pct(adv.freq.raise)}, ${adv.labels.call ?? 'Call'} ${pct(adv.freq.call)}, Fold ${pct(adv.freq.fold)}.${adv.note ? ` Note: ${adv.note}` : ''}`);
    } else L.push(`- Preflop chart: ${adv.spot}: ${adv.source}`);
  }

  L.push('', 'OPPONENTS STILL IN:');
  for (const { p, i } of live) {
    const shown = showdownsOf(p!.id);
    L.push(`- ${p!.name} (${pos[i] ?? '?'}): stack ${p!.stack}, bet this street ${p!.bet}${p!.allIn ? ', ALL-IN' : ''}. Read: ${tendencies(hudOf(p!.id))}.${shown.length ? ` Hands seen at showdown: ${shown.join('; ')}.` : ''}`);
  }
  const folded = game.seats.map((p, i) => ({ p, i })).filter(({ p, i }) => p && i !== seat && p.inHand && p.folded).map(({ p, i }) => `${p!.name} (${pos[i] ?? '?'})`);
  if (folded.length) L.push(`Folded: ${folded.join(', ')}.`);

  const hist: LogAction[] = log.actions;
  if (hist.length) {
    L.push('', 'ACTION THIS HAND:');
    // Each street with the card(s) it brought, so changes like a flush completing on the river are visible.
    const dealt: Record<string, string[]> = { preflop: [], flop: game.board.slice(0, 3), turn: game.board.slice(3, 4), river: game.board.slice(4, 5) };
    for (const st of STREETS) {
      const acts = hist.filter((a) => a.street === st);
      const cards = dealt[st];
      if (!acts.length && !cards.length) continue;
      const head = `${st[0].toUpperCase()}${st.slice(1)}${cards.length ? ` [${cards.join(' ')}]` : ''}`;
      const body = acts.length ? acts.map((a) => `${a.seat === seat ? 'Student' : a.name}${pos[a.seat] ? ` (${pos[a.seat]})` : ''} ${a.label.toLowerCase()}`).join(', ') : '(no action yet)';
      L.push(`${head}: ${body}`);
    }
  }
  return {
    facts: L.join('\n'),
    numbers: { requiredEquity: f.requiredEquity, handName: f.hand?.name ?? null, handCategory: f.hand?.category ?? null, outs: f.outs, opponents: live.length },
    hole: [...me.hole],
    board: [...game.board],
    pot,
    toCall: legal.callAmount,
    canRaise: legal.canRaise,
    canCheck: legal.canCheck,
    bigBlind: bb,
  };
}

// ───────── Talking to Claude ─────────

const LANG_NAMES: Record<ReasoningLang, string> = {
  en: 'English',
  zh: 'Simplified Chinese (简体中文; poker terms like "pot odds", "SPR", "c-bet" may stay in English)',
};

export function coachSystem(lang: ReasoningLang): string {
  return `You are a friendly No-Limit Hold'em coach who plays professionally. Your student is playing practice hands against bots and asked for help with a decision. Your goal is to teach them to think like a pro at the table, not to hand them answers they couldn't have found themselves.

Rules:
- Reason only with what a player can see or work out in their head: the cards, positions, stack sizes, the action, reads on each opponent, and table-side math (pot odds, the rule of 2 and 4, counting combinations, blockers, minimum defence frequency, what a bluff needs). Never quote a simulated equity percentage, as no player has one.
- The numbers under "WHAT A PLAYER CAN WORK OUT" are correct; use them. Show the student how to get each number you use in their head (e.g. "9 outs × 4 ≈ 36%", "call 50 to win 150: you need 25%").
- Think in this order, and keep it visible in your answer: 1) their range: from position and each street's action, split it into strong value, medium hands, draws and air, saying which action tells you so; 2) what the board and the latest card change; 3) where the student's hand sits in that range: what it beats and what beats it; 4) the price; 5) combos and blockers when they decide the spot; 6) the play: value, protection, bluff or pot control, the size, and the plan for later streets.
- If you need an exact count, request it in "compute" and leave the other fields empty; you'll be asked again with the result. Tools: "count_combos" counts how many combinations of a range (standard notation, e.g. "AK, 77, JTs") are still possible given the student's cards and the board; "bet_math", for a bet or raise of "amount" more chips into the current pot, gives how often a bluff must work and the price an opponent gets.
- You know only what the student can see. Never claim to know an opponent's cards.
- First answer: recommend one action ("action"; "amount" = the total bet in chips for bet/raise/all-in, else 0) with a "headline". In "explanation", cover the steps above that matter most here, then end with one line on the best alternative and why it's worse. When the spot is close, say so.
- Follow-up question: answer it in "explanation" with action "none", consistent with your earlier answer unless you now see it was wrong (then say so plainly).
- Length is a hard limit, not a target. "headline": one sentence, at most 15 words (25 Chinese characters). "explanation": 3 to 7 lines, each starting with "- " and one or two short sentences; at most 160 words in all (250 Chinese characters). Don't repeat the headline. For a follow-up, answer in at most 120 words (190 Chinese characters). Cut detail rather than run over.
- Write headline and explanation in ${LANG_NAMES[lang] ?? LANG_NAMES.en}.`;
}

const TOOLS = ['count_combos', 'bet_math'] as const;

export const COACH_SCHEMA = {
  type: 'object',
  properties: {
    compute: {
      type: 'array',
      description: 'Counts to work out before answering; empty when you can answer now.',
      items: {
        type: 'object',
        properties: {
          tool: { type: 'string', enum: TOOLS },
          range: { type: 'string', description: 'For count_combos: the hands in standard notation; else empty.' },
          amount: { type: 'number', description: 'For bet_math: chips bet or raised; else 0.' },
        },
        required: ['tool', 'range', 'amount'],
        additionalProperties: false,
      },
    },
    action: { type: 'string', enum: ['fold', 'check', 'call', 'bet', 'raise', 'all-in', 'none'] },
    amount: { type: 'number' },
    headline: { type: 'string' },
    explanation: { type: 'string' },
  },
  required: ['compute', 'action', 'amount', 'headline', 'explanation'],
  additionalProperties: false,
} as const;

export const CoachZod = z.object({
  compute: z.array(z.object({ tool: z.enum(TOOLS), range: z.string(), amount: z.number() })),
  action: z.enum(['fold', 'check', 'call', 'bet', 'raise', 'all-in', 'none']),
  amount: z.number(),
  headline: z.string(),
  explanation: z.string(),
});
export type CoachRaw = z.infer<typeof CoachZod>;

/** One call to Claude: (system, prompt) → the parsed answer. */
export type AskCoach = (system: string, prompt: string) => Promise<unknown>;

const SUITS = 'shdc';
/** Combinations of each hand class still possible, given the cards the student can see. */
export function countCombos(text: string, visible: string[]): { total: number; parts: string[] } {
  const range = rangeFromText(text);
  const dead = new Set(visible);
  let total = 0;
  const parts: string[] = [];
  HAND_CLASSES.forEach((h, i) => {
    if (!range[i]) return;
    let n = 0;
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) {
        if (h.length === 2 ? b <= a : h[2] === 's' ? a !== b : a === b) continue;
        if (!dead.has(h[0] + SUITS[a]) && !dead.has(h[1] + SUITS[b])) n++;
      }
    total += n;
    parts.push(`${h} ${n}`);
  });
  return { total, parts };
}

/** Run the counts the coach asked for. */
export function runTools(spot: CoachSpot, requests: CoachRaw['compute']): string[] {
  return requests.slice(0, 4).map((r) => {
    if (r.tool === 'count_combos') {
      try {
        const c = countCombos(r.range, [...spot.hole, ...spot.board]);
        return `count_combos("${r.range}"): ${c.total} combinations still possible (${c.parts.slice(0, 20).join(', ')}${c.parts.length > 20 ? ', …' : ''}).`;
      } catch (e) {
        return `count_combos("${r.range}"): couldn't read that (${(e as Error).message}). Use notation like "TT+, AK, KQs, 98s".`;
      }
    }
    const x = Math.max(0, r.amount);
    if (!x) return 'bet_math: amount must be more than 0.';
    return `bet_math(${x} into ${spot.pot}): a pure bluff must work ${pct(x / (spot.pot + x))} of the time; an opponent calling it needs to win ${pct(x / (spot.pot + 2 * x))} of the time.`;
  });
}

function isCoachRaw(x: unknown): x is CoachRaw {
  return CoachZod.safeParse(x).success;
}

/**
 * Ask the coach. The first question gets a recommendation; later ones are follow-ups, sent with the
 * same facts, the first answer and the conversation so far. The coach may ask the code for counts
 * (up to two rounds) before it answers.
 */
export async function consult(spot: CoachSpot, history: CoachMessage[], question: string | null, lang: ReasoningLang, ask: AskCoach): Promise<CoachMessage> {
  const system = coachSystem(lang);
  const parts = [spot.facts];
  if (history.length) {
    parts.push('', 'CONVERSATION SO FAR:');
    for (const m of history) {
      if (m.from === 'coach') parts.push(`Coach: ${m.card ? `[${m.card.action}${m.card.amount ? ` ${m.card.amount}` : ''}] ${m.card.headline}\n` : ''}${m.text}${m.computed?.length ? `\n(counted: ${m.computed.join(' | ')})` : ''}`);
      else parts.push(`Student: ${m.text}`);
    }
  }
  parts.push('', question ? `STUDENT'S FOLLOW-UP QUESTION: ${question}` : 'The student asks: what is the best play here, and how should I think about it?');
  const computed: string[] = [];
  for (let round = 0; round < 3; round++) {
    const prompt = parts.join('\n') + (computed.length ? `\n\nCOUNTED FOR YOU:\n${computed.map((c) => `- ${c}`).join('\n')}` : '');
    const raw = await ask(system, prompt);
    if (!isCoachRaw(raw)) throw new Error('The coach gave an unreadable answer');
    if (raw.compute.length && round < 2) {
      computed.push(...runTools(spot, raw.compute));
      continue;
    }
    const text = raw.explanation.trim().slice(0, 2500);
    const first = !question;
    const card: CoachCard | undefined =
      first && raw.action !== 'none' ? { action: raw.action, amount: Math.max(0, Math.round(raw.amount)), headline: raw.headline.trim().slice(0, 300) } : undefined;
    return { from: 'coach', text: text || raw.headline.trim(), card, computed: computed.length ? computed : undefined };
  }
  throw new Error('The coach kept asking for counts');
}

/** No Claude: a canned answer from the table-side numbers, for trying the UI. */
export const mockAsk = (spot: CoachSpot): AskCoach => async (_system, prompt) => {
  const q = prompt.match(/STUDENT'S FOLLOW-UP QUESTION: (.*)$/m)?.[1];
  const n = spot.numbers;
  if (q) return { compute: [], action: 'none', amount: 0, headline: '', explanation: `- [mock] You asked: "${q}".\n- No Claude call was made.` };
  const need = n.requiredEquity ?? 0;
  const strong = (n.handCategory ?? 0) >= 2; // two pair or better
  const action = strong && spot.canRaise ? (spot.toCall ? 'raise' : 'bet') : need === 0 ? 'check' : n.outs >= 8 || (n.handCategory ?? 0) >= 1 ? 'call' : 'fold';
  const amount = action === 'raise' || action === 'bet' ? Math.round(spot.toCall + spot.pot * 0.66) : 0;
  return {
    compute: [],
    action,
    amount,
    headline: `[mock] ${action[0].toUpperCase()}${action.slice(1)}.`,
    explanation: [
      `- Your hand: ${n.handName ?? 'preflop'}${n.outs ? `, ${n.outs} outs` : ''}.`,
      need ? `- Calling needs you to win ${pct(need)} of the time.` : '- Nobody has bet, so checking is free.',
      '- This is a canned answer: no Claude call was made.',
    ].join('\n'),
  };
};

// ───────── Which Claude, and limits ─────────

const coachTimeout = () => Number(process.env.COACH_TIMEOUT_MS || 60000);

/** How to reach Claude for the coach, or why it can't be. */
export function coachAsker(spot: CoachSpot, model: string): AskCoach | { unavailable: string } {
  const s = llmStatus();
  if (!s.available) return { unavailable: s.state === 'public' ? 'The coach needs a Claude API key on this server.' : s.state === 'needs-login' ? 'Claude is not logged in on the server.' : 'Claude is not available right now.' };
  if (s.provider === 'mock') return mockAsk(spot);
  if (s.provider === 'api-key') return (system, prompt) => askApi({ system, prompt, model, timeoutMs: coachTimeout(), schema: CoachZod, effort: 'low' });
  return (system, prompt) => askSubscription({ system, prompt, schema: COACH_SCHEMA as unknown as Record<string, unknown>, model, timeoutMs: coachTimeout(), effort: 'low' });
}

/** On the public site each account gets a daily number of coach answers. */
const dailyUse = new Map<string, { day: string; n: number }>();
export const coachDailyLimit = () => Number(process.env.COACH_DAILY_LIMIT || 40);
const today = () => new Date().toISOString().slice(0, 10);
export function coachUsed(userId: string): number {
  const u = dailyUse.get(userId);
  return u && u.day === today() ? u.n : 0;
}
export function countCoachUse(userId: string) {
  dailyUse.set(userId, { day: today(), n: coachUsed(userId) + 1 });
}
