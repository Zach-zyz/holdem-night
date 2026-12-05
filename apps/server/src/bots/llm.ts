import type { Bot, BotContext, BotDecision } from './types';
import { info, passive, raiseTo } from './util';
import { mediumBot } from './medium';
import { systemPrompt, DECISION_SCHEMA, describe, isRawDecision } from './prompt';
import { apiModel, apiKeyConfigured, askApi } from './providers/api';
import { subscriptionModel, askSubscription, checkSubscription, subscriptionStatus } from './providers/subscription';

const timeoutMs = () => Number(process.env.LLM_TIMEOUT_MS || 45000);

export type LlmStatus =
  | { available: true; provider: 'api-key' | 'subscription' | 'mock'; model: string; state: 'ready'; message?: string }
  | { available: false; provider: 'subscription'; model: string; state: 'checking' | 'needs-login' | 'error' | 'public'; message?: string };

/** PUBLIC_MODE=1: the server is reachable by others, so the personal Claude subscription must not be used. */
const publicMode = () => process.env.PUBLIC_MODE === '1';

/** Which way Claude is reached: an API key if one is set, otherwise this computer's Claude login. */
export function llmStatus(): LlmStatus {
  // LLM_PROVIDER=mock: canned reasoning, no Claude calls (for trying the UI without using any quota).
  if (process.env.LLM_PROVIDER === 'mock') return { available: true, provider: 'mock', model: 'mock', state: 'ready' };
  if (apiKeyConfigured()) return { available: true, provider: 'api-key', model: apiModel(), state: 'ready' };
  if (publicMode()) return { available: false, provider: 'subscription', model: subscriptionModel(), state: 'public', message: 'Claude bots are off on the public site.' };
  const s = subscriptionStatus();
  if (s.state === 'ready') return { available: true, provider: 'subscription', model: subscriptionModel(), state: 'ready' };
  return {
    available: false,
    provider: 'subscription',
    model: subscriptionModel(),
    state: s.state === 'unknown' ? 'checking' : s.state,
    message: s.message || undefined,
  };
}

export function llmAvailable() {
  return llmStatus().available;
}

/** Refresh the subscription login check if it's stale (no-op with an API key). */
export function refreshLlmStatus(force = false) {
  if (apiKeyConfigured() || process.env.LLM_PROVIDER === 'mock' || publicMode()) return Promise.resolve();
  return checkSubscription(force);
}

function label(ctx: BotContext, d: BotDecision) {
  const a = d.action;
  const { legal } = info(ctx);
  if (a.type === 'raise') return `${ctx.game.currentBet > 0 ? 'Raise' : 'Bet'} to ${a.amount}`;
  if (a.type === 'call') return `Call ${legal.callAmount}`;
  return a.type[0].toUpperCase() + a.type.slice(1);
}

const ZH_WHY: Record<string, string> = {
  'Claude is not logged in on the server': '服务器上的 Claude 未登录',
  "Claude isn't available": 'Claude 不可用',
  'Claude gave an unreadable answer': 'Claude 的回答无法解析',
  "Claude didn't answer in time": 'Claude 没能及时回答',
  'Claude declined this one': 'Claude 拒绝了这一手',
  'Claude ran into an error': 'Claude 出错了',
};

/** Claude-powered bot with private reasoning. Falls back to the medium bot on any problem. */
export const llmBot: Bot = {
  async decide(ctx: BotContext): Promise<BotDecision> {
    const zh = ctx.lang === 'zh';
    const fallback = (why: string): BotDecision => {
      const d = mediumBot.decide(ctx) as BotDecision;
      return {
        ...d,
        fallback: true,
        thoughts: zh ? `（${ZH_WHY[why] ?? why}——凭直觉行动：${label(ctx, d)}。）` : `(${why} — played by instinct: ${label(ctx, d).toLowerCase()}.)`,
      };
    };
    const status = llmStatus();
    if (!status.available) return fallback(status.state === 'needs-login' ? 'Claude is not logged in on the server' : "Claude isn't available");
    if (status.provider === 'mock') {
      const d = mediumBot.decide(ctx) as BotDecision;
      const { legal, pot } = info(ctx);
      const tag = `[mock${ctx.persona ? ` ${ctx.persona.archetype}${(ctx.tilt ?? 0) >= 0.15 ? ' tilted' : ''}` : ''}${ctx.model ? ` · ${ctx.model}` : ''}]`;
      // Some table talk too, so the speech bubbles can be tried out without Claude.
      const lines = ['Ugh, paired board again. Checking, no luck here.', "Even I can't make magic out of this one.", "Let's see what the flop brings.", 'Nice hand.'];
      return {
        ...d,
        chat: d.chat ?? (Math.random() < 0.5 ? lines[Math.floor(Math.random() * lines.length)] : undefined),
        thoughts: zh
          ? `${tag} 底池 ${pot}，${legal.callAmount ? `需要跟注 ${legal.callAmount}` : '前面都过牌了'}。我的判断：目前还没人表现出真正的强牌，所以我选择 ${label(ctx, d)}。`
          : `${tag} Pot is ${pot}, ${legal.callAmount ? `${legal.callAmount} to call` : 'checked to me'}. My read: nobody has shown real strength yet, so I'll ${label(ctx, d).toLowerCase()}.`,
      };
    }
    try {
      const effort = decisionEffort(ctx);
      const prompt = describe(ctx);
      const system = systemPrompt(ctx.lang);
      const raw =
        status.provider === 'api-key'
          ? await askApi({ system, prompt, model: ctx.model, timeoutMs: timeoutMs(), effort })
          : await askSubscription({ system, prompt, schema: DECISION_SCHEMA, model: ctx.model, timeoutMs: timeoutMs(), effort });
      if (!isRawDecision(raw)) return fallback('Claude gave an unreadable answer');
      const { legal, bb } = info(ctx);
      const chat = raw.tableTalk?.trim().slice(0, 80) || undefined;
      const thoughts = raw.handNotes.trim().slice(0, 1500);
      const noteText = typeof raw.opponentNote === 'string' ? raw.opponentNote.trim().slice(0, 200) : '';
      const notePlayer = typeof raw.notePlayer === 'string' ? raw.notePlayer.trim() : '';
      const opponentNote = noteText && notePlayer ? { player: notePlayer, note: noteText } : undefined;
      switch (raw.action) {
        case 'fold':
          return { action: legal.canCheck ? { type: 'check' } : { type: 'fold' }, chat, thoughts, opponentNote };
        case 'check':
        case 'call':
          return { action: passive(legal), chat, thoughts, opponentNote };
        case 'raise':
          return { action: raiseTo(legal, raw.raiseTo, bb), chat, thoughts, opponentNote };
      }
    } catch (err) {
      const msg = (err as Error).message;
      console.warn('[llm bot]', msg);
      return fallback(/timed out/i.test(msg) ? "Claude didn't answer in time" : /safeguard|usage policy|aup/i.test(msg) ? 'Claude declined this one' : 'Claude ran into an error');
    }
    return fallback('Claude ran into an error');
  },
};

/**
 * How hard Claude thinks: "medium" for big decisions (a pot over 20 big blinds, or whether to go
 * all-in or call one), "low" for the rest.
 */
export function decisionEffort(ctx: BotContext): 'low' | 'medium' {
  const { p, legal, pot, bb } = info(ctx);
  if (pot > 20 * bb) return 'medium';
  const facingAllIn = ctx.game.seats.some((s, i) => i !== ctx.seat && s?.inHand && !s.folded && s.allIn && s.bet > p.bet);
  const callIsAllIn = legal.callAmount > 0 && legal.callAmount >= p.stack;
  const stackUnderPot = p.stack <= pot;
  return facingAllIn || callIsAllIn || stackUnderPot ? 'medium' : 'low';
}
