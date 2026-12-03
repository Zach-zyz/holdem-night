// Claude through the Claude Agent SDK, which runs Claude Code and uses the Claude account logged in
// on this computer (a Pro/Max subscription) — no API key needed. Personal, local use only.
import os from 'node:os';
import { query } from '@anthropic-ai/claude-agent-sdk';

/** Read when used, so a .env loaded at start-up applies. */
export const subscriptionModel = () => process.env.LLM_MODEL || 'sonnet';
const STATUS_TTL_MS = 10 * 60 * 1000;

export type LoginState = 'unknown' | 'checking' | 'ready' | 'needs-login' | 'error';
let state: LoginState = 'unknown';
let message = '';
let checkedAt = 0;
let checking: Promise<void> | null = null;

export function subscriptionStatus() {
  return { state, message };
}

/** Environment for the Claude Code process, minus variables inherited from any Claude Code session the server was started from. */
function cleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'holdem-night/1.0' };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || (k.startsWith('CLAUDE_CODE_') && k !== 'CLAUDE_CODE_OAUTH_TOKEN')) delete env[k];
  }
  return env;
}

const isAuthError = (msg: string) => /authenticat|log ?in|logged|oauth|credential|401|token/i.test(msg);

/** One structured-output call. Resolves with the parsed object, or throws. */
export async function askSubscription(opts: {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  model?: string;
  timeoutMs: number;
  effort?: 'low' | 'medium';
}): Promise<unknown> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), opts.timeoutMs);
  try {
    let out: unknown;
    for await (const m of query({
      prompt: opts.prompt,
      options: {
        model: opts.model ?? subscriptionModel(),
        systemPrompt: opts.system,
        tools: [],
        maxTurns: 2,
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        effort: opts.effort ?? 'low',
        cwd: os.tmpdir(),
        env: cleanEnv(),
        abortController: abort,
        outputFormat: { type: 'json_schema', schema: opts.schema },
      },
    })) {
      if (m.type !== 'result') continue;
      if (m.subtype !== 'success' || m.is_error) {
        throw new Error('result' in m && typeof m.result === 'string' ? m.result : `Claude stopped early (${m.subtype})`);
      }
      out = m.structured_output;
    }
    if (out === undefined) throw new Error('Claude returned no structured answer');
    state = 'ready';
    message = '';
    checkedAt = Date.now();
    return out;
  } catch (err) {
    const msg = abort.signal.aborted ? `Timed out after ${Math.round(opts.timeoutMs / 1000)}s` : (err as Error).message;
    if (!abort.signal.aborted && isAuthError(msg)) {
      state = 'needs-login';
      message = msg;
      checkedAt = Date.now();
    }
    throw new Error(msg);
  } finally {
    clearTimeout(timer);
  }
}

/** Check (cheaply, with Haiku) whether this computer's Claude login works. Cached for 10 minutes. */
export function checkSubscription(force = false): Promise<void> {
  if (checking) return checking;
  if (!force && state !== 'unknown' && Date.now() - checkedAt < STATUS_TTL_MS) return Promise.resolve();
  if (state === 'unknown') state = 'checking';
  checking = askSubscription({
    system: 'Answer tersely.',
    prompt: 'Reply with ok=true.',
    schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
    model: 'haiku',
    timeoutMs: 30000,
  })
    .then(() => undefined)
    .catch((err: Error) => {
      if (state !== 'needs-login') {
        state = 'error';
        message = err.message;
      }
      checkedAt = Date.now();
    })
    .finally(() => {
      checking = null;
    });
  return checking;
}
