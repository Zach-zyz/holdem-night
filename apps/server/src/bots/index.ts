import type { Difficulty } from '@poker/engine';
import type { Bot } from './types';
import { easyBot } from './easy';
import { mediumBot } from './medium';
import { hardBot } from './hard';
import { llmBot } from './llm';

export const bots: Record<Difficulty, Bot> = { easy: easyBot, medium: mediumBot, hard: hardBot, llm: llmBot };
export { llmAvailable, llmStatus, refreshLlmStatus } from './llm';
export type { Bot, BotContext } from './types';
