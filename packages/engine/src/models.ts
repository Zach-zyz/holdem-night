// The Claude models a player can pick for the Claude bots.
export const CLAUDE_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', desc: 'Fastest. Quick, lighter reads.' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', desc: 'Balanced speed and judgement.' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', desc: 'Deeper reads and plans.' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', desc: 'Most capable. Uses the most quota.' },
] as const;

export type ClaudeModel = (typeof CLAUDE_MODELS)[number]['id'];
export const DEFAULT_CLAUDE_MODEL: ClaudeModel = 'claude-sonnet-5-5';

/** A known model id, or null. Short names such as "opus" are accepted too. */
export function claudeModel(x: unknown): ClaudeModel | null {
  const s = String(x ?? '').toLowerCase();
  return CLAUDE_MODELS.find((m) => m.id === s || m.id.split('-')[1] === s)?.id ?? null;
}
