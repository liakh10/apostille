#!/usr/bin/env node
// Start the gateway from the environment. Grade B lab: `APOSTILLE_LAB=1 APOSTILLE_OPEN=1 node gateway/bin/gateway.mjs`.
import { fromEnv } from '../src/config.mjs';

const gw = await fromEnv();
if (!process.env.APOSTILLE_NO_CLOCK_START) await gw.clock.start?.();
const addr = await gw.listen();
process.stderr.write(`apostille gateway: notary ${gw.notary.pubB58} grade ${gw.notary.grade} on http://${addr.address}:${addr.port}\n`);
const stop = async () => { gw.clock.stop?.(); await gw.close(); await gw.log.close().catch(() => {}); await gw.log.settled(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
