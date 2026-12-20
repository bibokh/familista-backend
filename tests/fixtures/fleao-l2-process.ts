/**
 * One Familista process for tests/fleao-l2-db.integration.test.ts: the emergency stop and the governance chain's
 * worker, booted as src/server.ts boots them, behind the database the parent created. The parent drives it over IPC,
 * kills it to simulate a crash, and starts another to simulate the restart or deployment after it.
 */
/* eslint-disable @typescript-eslint/no-var-requires */
type Msg = { id: number; cmd: string; [k: string]: unknown };
const reply = (m: Msg, body: Record<string, unknown>) => process.send?.({ id: m.id, ...body });

async function main(): Promise<void> {
  const stop = require('../../src/platform/intelligence/emergency-stop');
  const chain = require('../../src/platform/governance/platform-audit-chainer');
  await stop.startEmergencyStop();
  // The worker as the server starts it, with the timings the parent asks for, so a test waits seconds, not minutes.
  const t = JSON.parse(process.env.FLEAO_L2_CHAIN_TIMINGS ?? '{}');
  chain.startPlatformAuditChain({
    ...t,
    escalate: (e: unknown) => process.send?.({ escalated: e }),
  });

  process.on('message', (m: Msg) => {
    void (async () => {
      try {
        if (m.cmd === 'change') {
          const t0 = Date.now();
          const r = await stop.changeStop({ userId: String(m.userId) }, m.change);
          // The stop as this process now enforces it: engaged means engaged here, whatever the chain is doing.
          reply(m, { ms: Date.now() - t0, changed: r.changed, version: r.state.version, active: r.state.active.map((a: { scope: string }) => a.scope) });
        } else if (m.cmd === 'chain-status') {
          reply(m, { status: chain.platformAuditChainStatus() });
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
  process.send?.({ ready: true, pid: process.pid });
}

main().catch((err) => {
  process.send?.({ ready: false, error: (err as Error).message ?? String(err) });
  process.exit(1);
});
