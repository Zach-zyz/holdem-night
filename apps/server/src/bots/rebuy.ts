// How many buy-ins a bot takes when it goes broke at a cash table. Claude bots think it over (how
// much they've lost, how deep the others are, their style and mood); the others use a rule of thumb.
import { z } from 'zod';
import { ARCHETYPES, type Persona } from './persona';
import { llmStatus } from './llm';
import { askApi } from './providers/api';
import { askSubscription } from './providers/subscription';
import type { ReasoningLang } from './types';

export const MAX_REBUY_BUYINS = 5;

export interface RebuySpot {
  name: string;
  /** One buy-in: the table's starting stack. */
  buyIn: number;
  bigBlind: number;
  /** Chips put in so far this game, and how many buy-ins that is. */
  totalBoughtIn: number;
  buyInsSoFar: number;
  handsPlayed: number;
  /** Everyone else's stacks. */
  others: { name: string; stack: number; isHuman: boolean }[];
  persona?: Persona;
  tilt: number;
  /** Most buy-ins allowed (table maximum). */
  maxBuyIns: number;
}

export interface RebuyDecision {
  buyIns: number;
  /** Claude's reasoning, shown in the hand review. */
  reason?: string;
  tableTalk?: string;
}

const clampN = (n: number, max: number) => Math.max(1, Math.min(max, Math.round(n) || 1));

/** Rule of thumb: enough to cover the deepest stack, more for gamblers and when tilted, less after heavy losses. */
export function ruleRebuy(s: RebuySpot): RebuyDecision {
  const deepest = Math.max(0, ...s.others.map((o) => o.stack));
  let n = Math.round(deepest / s.buyIn);
  n = Math.max(1, Math.min(3, n));
  const risk = s.persona?.traits.risk ?? 0.5;
  if (risk > 0.65) n++;
  if (risk < 0.3) n = 1;
  if (s.tilt >= 0.5) n++;
  if (s.buyInsSoFar >= 4 && risk < 0.6) n = 1; // down a lot: buy in small
  return { buyIns: clampN(n, Math.min(s.maxBuyIns, MAX_REBUY_BUYINS)) };
}

const SYSTEM = `You play a character at a friendly online No-Limit Texas Hold'em cash table. The character just lost their whole stack and is buying back in. Decide how many buy-ins (1 to {MAX}) to take, in character: think about how much they have already lost this game, how deep the other players are (covering the big stacks lets you win more from them, but risks more), and the character's style and mood.
Write "reason" in {LANG}: 1-3 sentences, first person, in the character's voice. Write "tableTalk" in {LANG}: a short line said at the table as they rebuy (max 10 words), or an empty string. Never name the character's style label.`;

const LANG = { en: 'English', zh: 'Simplified Chinese (简体中文)' };

function describeSpot(s: RebuySpot): string {
  const bb = (x: number) => `${Math.round(x / s.bigBlind)} BB`;
  const lines = [
    `Your character is ${s.name}. One buy-in is ${s.buyIn} chips (${bb(s.buyIn)}); blinds ${s.bigBlind / 2}/${s.bigBlind}.`,
    `This game so far: ${s.handsPlayed} hands, you've bought in ${s.buyInsSoFar} time(s) for ${s.totalBoughtIn} chips in total, and lost all of it.`,
    'The other stacks:',
    ...s.others.map((o) => `- ${o.name}${o.isHuman ? ' [human]' : ''}: ${o.stack} (${bb(o.stack)}, ${(o.stack / s.buyIn).toFixed(1)} buy-ins)`),
  ];
  if (s.persona) {
    const a = ARCHETYPES[s.persona.archetype];
    lines.push(`Your style: ${a.habits} Willingness to risk your stack: ${Math.round(s.persona.traits.risk * 100)}%.`);
    lines.push(`Your voice: ${a.talk}`);
  }
  if (s.tilt >= 0.15) lines.push(`Mood: you're ${s.tilt >= 0.5 ? 'steaming' : 'a bit rattled'} after the last loss.`);
  lines.push(`You may take 1 to ${Math.min(s.maxBuyIns, MAX_REBUY_BUYINS)} buy-ins.`);
  return lines.join('\n');
}

const Answer = z.object({
  buyIns: z.number().describe('How many buy-ins to take.'),
  reason: z.string(),
  tableTalk: z.string(),
});
const ANSWER_SCHEMA = {
  type: 'object',
  properties: { buyIns: { type: 'integer' }, reason: { type: 'string' }, tableTalk: { type: 'string' } },
  required: ['buyIns', 'reason', 'tableTalk'],
  additionalProperties: false,
};

/** Ask Claude; falls back to the rule of thumb if Claude isn't available or doesn't answer. */
export async function claudeRebuy(s: RebuySpot, opts: { lang: ReasoningLang; model?: string }): Promise<RebuyDecision> {
  const max = Math.min(s.maxBuyIns, MAX_REBUY_BUYINS);
  const status = llmStatus();
  if (!status.available || status.provider === 'mock') return ruleRebuy(s);
  const system = SYSTEM.replace('{MAX}', String(max)).replaceAll('{LANG}', LANG[opts.lang]);
  const prompt = describeSpot(s);
  try {
    const raw = (status.provider === 'api-key'
      ? await askApi({ system, prompt, model: opts.model, timeoutMs: 30_000, schema: Answer })
      : await askSubscription({ system, prompt, schema: ANSWER_SCHEMA, model: opts.model, timeoutMs: 30_000 })) as z.infer<typeof Answer>;
    return {
      buyIns: clampN(Number(raw.buyIns), max),
      reason: String(raw.reason ?? '').trim().slice(0, 600) || undefined,
      tableTalk: String(raw.tableTalk ?? '').trim().slice(0, 80) || undefined,
    };
  } catch (e) {
    console.warn('[rebuy]', (e as Error).message);
    return ruleRebuy(s);
  }
}
