'use strict';
// Entry of the hook in each agent's definition (.claude/agents/*.md): node lab/office/agent-hook.js <definition name>
// ─────────────────────────────────────────────────────────────────────────────
// Claude Code runs it before the agent's Bash, Edit, Write and NotebookEdit calls,
// with the call as JSON on standard input. Exit 2 blocks the call and tells the agent
// why; exit 0 lets it through. Any other exit would let it through too, so whatever
// goes wrong in here blocks.

const block = (why) => { process.stderr.write(`Blocked by the office guard: ${why}\n`); process.exit(2); };
process.on('uncaughtException', (e) => block(`the guard itself failed (${e && e.message})`));
process.on('unhandledRejection', (e) => block(`the guard itself failed (${e && e.message})`));

const root = require('path').resolve(__dirname, '..', '..');
process.env.TS_NODE_PROJECT = require('path').join(root, 'tsconfig.json');
require(require.resolve('ts-node/register/transpile-only', { paths: [root] }));
const { judgeCall } = require('./agent-call.ts');

const why = judgeCall(process.argv[2] || '', require('fs').readFileSync(0, 'utf8'));
if (why) block(why);
process.exit(0);
