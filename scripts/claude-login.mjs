// Log in to Claude (your Pro/Max subscription) for the Claude bots, using the Claude Code
// binary that ships with the Agent SDK. Usage: npm run claude:login  [status|logout]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
const bundled = path.join(root, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, exe);
if (!existsSync(bundled)) {
  console.error(`Could not find the Claude Code binary at ${bundled}. Run "npm install" first.`);
  process.exit(1);
}
const env = { ...process.env };
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || (k.startsWith('CLAUDE_CODE_') && k !== 'CLAUDE_CODE_OAUTH_TOKEN')) delete env[k];

const sub = process.argv[2] ?? 'login';
const args = sub === 'login' ? ['auth', 'login', '--claudeai'] : ['auth', sub, ...(sub === 'status' ? ['--text'] : [])];
const r = spawnSync(bundled, args, { stdio: 'inherit', env });
if (sub === 'login' && r.status === 0) console.log('\nDone. In the app, open "Play vs AI" and press "check again" next to the Claude level.');
process.exit(r.status ?? 1);
