import type { Bot, BotContext } from './types';
import { info, equity, preflopStrength, raiseTo, passive, checkOrFold } from './util';

/** Loose-passive "calling station" with random mistakes. */
export const easyBot: Bot = {
  decide(ctx: BotContext) {
    const { p, legal, pot, bb, preflop } = info(ctx);
    const strength = preflop ? preflopStrength(p.hole) : equity(ctx, 120);
    const r = Math.random();
    const bigBet = legal.callAmount > Math.max(bb * 6, p.stack * 0.4);

    if (strength > 0.7 && r < 0.35) return { action: raiseTo(legal, legal.minRaiseTo + (r < 0.1 ? pot / 2 : 0), bb) };
    if (r < 0.05) return { action: raiseTo(legal, legal.minRaiseTo, bb) }; // random poke
    if (legal.callAmount === 0) return { action: passive(legal) };
    if (bigBet && strength < 0.35 && r < 0.7) return { action: checkOrFold(legal) };
    if (strength < 0.15 && r < 0.4) return { action: checkOrFold(legal) };
    return { action: passive(legal) };
  },
};
