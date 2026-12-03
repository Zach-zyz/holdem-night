// Claude through the Anthropic API (needs ANTHROPIC_API_KEY).
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

export const apiModel = () => process.env.LLM_MODEL || 'claude-sonnet-5-5';

let client: Anthropic | null = null;

export function apiKeyConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

const Decision = z.object({
  handNotes: z.string().describe("The character's notes on this decision, 2-5 sentences."),
  action: z.enum(['fold', 'check', 'call', 'raise']),
  raiseTo: z.number().describe('Total bet for this street when action is raise; 0 otherwise.'),
  tableTalk: z.string().describe('Short line said out loud, or empty.'),
  notePlayer: z.string().describe('Opponent the note is about, or empty.'),
  opponentNote: z.string().describe('One-line note for your notebook, or empty.'),
});

export async function askApi(opts: { system: string; prompt: string; model?: string; timeoutMs: number; schema?: z.ZodType; effort?: 'low' | 'medium' }): Promise<unknown> {
  if (!client) client = new Anthropic({ maxRetries: 0 });
  try {
    const response = await client.messages.parse(
      {
        model: opts.model ?? apiModel(),
        max_tokens: 3000,
        output_config: { effort: opts.effort ?? 'low', format: zodOutputFormat(opts.schema ?? Decision) },
        system: opts.system,
        messages: [{ role: 'user', content: opts.prompt }],
      },
      { timeout: opts.timeoutMs },
    );
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to answer');
    if (!response.parsed_output) throw new Error('Claude returned no structured answer');
    return response.parsed_output;
  } catch (err) {
    if (err instanceof Anthropic.APIError) throw new Error(`API error ${err.status}: ${err.message}`);
    throw err;
  }
}
