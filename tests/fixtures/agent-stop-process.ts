/**
 * One Familista process for tests/agent-emergency-stop.integration.test.ts.
 *
 *   api     the HTTP application, as `src/server.ts` serves it: the routes, the guards, the controllers.
 *   worker  the AI agent worker, as the leader process runs it.
 *
 * Both boot what production boots for the agents' emergency stop (when that module exists), so two of these are two
 * production processes behind one database: the shape `WEB_CONCURRENCY > 1` or a second instance gives. The parent
 * drives them over IPC and never shares memory with them.
 */
import { once } from 'events';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

type Msg = { id: number; cmd: string; [k: string]: unknown };

function reply(m: Msg, body: Record<string, unknown>): void {
  process.send?.({ id: m.id, ...body });
}

/* eslint-disable @typescript-eslint/no-var-requires */
function optional(path: string): Record<string, unknown> | null {
  try { return require(path); } catch (err) {
    if ((err as { code?: string }).code === 'MODULE_NOT_FOUND' && String((err as Error).message).includes(path.split('/').pop()!)) return null;
    throw err;
  }
}

async function main(): Promise<void> {
  const role = process.argv[2];
  const stop = optional('../../src/platform/intelligence/emergency-stop');
  if (stop && typeof stop.startEmergencyStop === 'function') await (stop.startEmergencyStop as () => Promise<void>)();

  let server: Server | null = null;
  if (role === 'api') {
    const app = require('../../src/app').createApp();
    server = app.listen(0, '127.0.0.1') as Server;
    await once(server, 'listening');
  }
  const worker = role === 'worker' ? require('../../src/workers/ai-agent.worker') : null;

  process.on('message', (m: Msg) => {
    void (async () => {
      try {
        if (m.cmd === 'run-job') {
          reply(m, { ran: await worker.runAgentJobNow(String(m.jobId)) });
        } else if (m.cmd === 'run-jobs') {
          // Concurrently, as a busy worker and a person waiting on the Design Studio would.
          const ids = (m.jobIds as string[]).map(String);
          const ran = await Promise.all(ids.map((id) => worker.runAgentJobNow(id).catch((e: Error) => `error: ${e.message}`)));
          reply(m, { ran });
        } else if (m.cmd === 'authorize') {
          // What authorizeTool answers in this process, for this agent and tool: the path every agent tool call takes.
          const { authorizeTool } = require('../../src/platform/intelligence/agents');
          const { agentIdentity } = require('../../src/platform/intelligence/agent-jobs');
          reply(m, { decision: authorizeTool(agentIdentity(m.agent, m.clubId), String(m.tool)) });
        } else if (m.cmd === 'stop-state') {
          const fn = stop && (stop.localStopSnapshot as (() => unknown) | undefined);
          reply(m, { snapshot: fn ? fn() : null });
        } else if (m.cmd === 'exit') {
          reply(m, { ok: true });
          setTimeout(() => process.exit(0), 10);
        } else {
          reply(m, { error: `unknown command ${m.cmd}` });
        }
      } catch (err) {
        reply(m, { error: (err as Error).message ?? String(err) });
      }
    })();
  });

  process.send?.({ ready: true, port: server ? (server.address() as AddressInfo).port : null, pid: process.pid });
}
/* eslint-enable @typescript-eslint/no-var-requires */

main().catch((err) => {
  process.send?.({ ready: false, error: (err as Error).message ?? String(err) });
  process.exit(1);
});
