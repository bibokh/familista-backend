'use strict';
// The office guard as Claude Code calls it (.claude/settings.json, PreToolUse): before every Bash, Edit, Write and
// NotebookEdit call of a session in this repository, with the call as JSON on standard input.
// ─────────────────────────────────────────────────────────────────────────────
// It judges the engineering agents (.claude/agents/) and nobody else: a call without one of their names is the
// Owner's own session and passes at once. Exit 2 blocks the call and tells the agent why; exit 0 lets it through. Any
// other exit would let it through too, so once an agent's name was read, whatever goes wrong in here blocks.
//
// It stands in the settings and not in each definition, because Claude Code skips a definition's hooks where nobody
// accepted the workspace-trust dialog, and a cloud session never shows one. Whether it is live is shown by a control
// and not by this file: the lead has every agent try a refused command first (.claude/agents/solution-architect.md).

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const input = fs.readFileSync(0, 'utf8');
let agent = null;
try { agent = JSON.parse(input).agent_type || null; } catch { process.stderr.write('Blocked by the office guard: the call could not be read\n'); process.exit(2); }
if (typeof agent !== 'string' || !/^[a-z-]+$/.test(agent) || !fs.existsSync(path.join(root, '.claude', 'agents', `${agent}.md`))) process.exit(0);

const block = (why) => { process.stderr.write(`Blocked by the office guard: ${why}\n`); process.exit(2); };
process.on('uncaughtException', (e) => block(`the guard itself failed (${e && e.message})`));
process.on('unhandledRejection', (e) => block(`the guard itself failed (${e && e.message})`));

process.env.TS_NODE_PROJECT = path.join(root, 'tsconfig.json');
require(require.resolve('ts-node/register/transpile-only', { paths: [root] }));
const { judgeCall } = require('./agent-call.ts');

const why = judgeCall(agent, input);
if (why) block(why);
process.exit(0);
