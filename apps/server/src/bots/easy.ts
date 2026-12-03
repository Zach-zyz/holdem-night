import type { Bot, BotContext } from './types';
import { bluffScale, styleShift } from './persona';
import { info, equity, preflopStrength, raiseTo, passive, checkOrFold } from './util';

/** Loose-passive "calling station" with random mistakes. */
export const easyBot: Bot = {
  decide(ctx: BotContext) {
    const { p, legal, pot, bb, preflop } = info(ctx);
    const strength = preflop ? preflopStrength(p.hole) : equity(ctx, 120);
    const r = Math.random();
    const sh = styleShift(ctx.persona, ctx.tilt);
    const bigBet = legal.callAmount > Math.max(bb * 6, p.stack * 0.4);

    if (strength > 0.7 - sh.aggr * 0.2 && r < 0.35 + sh.aggr * 0.5) return { action: raiseTo(legal, legal.minRaiseTo + (r < 0.1 ? pot / 2 : 0), bb) };
    if (r < 0.05 * bluffScale(sh)) return { action: raiseTo(legal, legal.minRaiseTo, bb) }; // random poke
    if (legal.callAmount === 0) return { action: passive(legal) };
    if (bigBet && strength < 0.35 - sh.risk * 0.3 && r < 0.7) return { action: checkOrFold(legal) };
    if (strength < 0.15 - sh.loose * 0.6 && r < 0.4 - sh.loose * 0.5) return { action: checkOrFold(legal) };
    return { action: passive(legal) };
  },
};
