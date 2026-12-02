/* The indexer: follows the program's own transaction history (getSignaturesForAddress on the program id, then
   getTransaction with maxSupportedTransactionVersion 1), folds the events in slot order (fold.mjs), then refreshes the
   accounts the events named, by address: Config, the four pools, each notary, each witness, each touched tab. No account
   scans (Agave 5.0). Writes the state atomically (tmp + rename) where api/v1 reads it. */
import fs from 'node:fs';
import path from 'node:path';
import { emptyState, apply, mergeAccounts } from './fold.mjs';

export class Indexer {
  constructor({ chain, stateFile, log = () => {}, pageLimit = 1000 }) {
    Object.assign(this, { chain, stateFile, log, pageLimit });
    this.state = this.load();
    this.rent = new Map();
  }

  load() {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (s.v === 1 && s.program_id === this.chain.program.toBase58()) return s;
    } catch { /* fresh */ }
    return emptyState(this.chain.program.toBase58());
  }

  save() {
    if (!this.stateFile) return;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, (k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    fs.renameSync(tmp, this.stateFile);
  }

  /** new signatures since the cursor, oldest first */
  async newSignatures() {
    const out = [];
    let before;
    for (;;) {
      const page = await this.chain.read(c => c.getSignaturesForAddress(this.chain.program, { until: this.state.cursor || undefined, before, limit: this.pageLimit }, 'confirmed'));
      out.push(...page);
      if (page.length < this.pageLimit) break;
      before = page[page.length - 1].signature;
    }
    return out.reverse();
  }

  async poll() {
    const sigs = await this.newSignatures();
    const touched = { tabs: new Set() };
    let n = 0;
    for (const s of sigs) {
      if (s.err) { this.state.cursor = s.signature; continue; }
      const tx = await this.chain.tx(s.signature);
      if (!tx) break; // not visible yet at this commitment: retry next poll from here
      if (!tx.meta?.err) {
        for (const ev of this.chain.events(tx.meta?.logMessages)) {
          apply(this.state, ev, { sig: s.signature, slot: tx.slot, caller: ev.caller });
          if (ev.data?.tab) touched.tabs.add(ev.data.tab);
          n++;
        }
      }
      this.state.cursor = s.signature;
    }
    await this.refresh(touched);
    this.save();
    if (n) this.log(`indexed ${n} events from ${sigs.length} transactions`);
    return { transactions: sigs.length, events: n };
  }

  async free(info) {
    if (!info) return 0;
    const len = info.data.length;
    if (!this.rent.has(len)) this.rent.set(len, await this.chain.read(c => c.getMinimumBalanceForRentExemption(len)));
    return info.lamports - this.rent.get(len);
  }

  async refresh(touched) {
    const ch = this.chain;
    const slot = await ch.slot();
    const config = await ch.config().catch(() => null);
    const pools = {};
    const names = ['ops', 'witness_pool', 'fidelity', 'treasury'];
    const infos = await ch.read(c => c.getMultipleAccountsInfo([0, 1, 2, 3].map(k => ch.poolPda(k)), 'confirmed'));
    for (let k = 0; k < 4; k++) {
      let owed = 0n;
      try { owed = infos[k] ? BigInt(ch.coder.account('Pool', new Uint8Array(infos[k].data)).owed) : 0n; } catch { /* not a Pool */ }
      pools[names[k]] = infos[k] ? Math.max(0, (await this.free(infos[k])) - Number(owed)) : 0;
    }
    const decodeMany = async (name, keys, pda) => {
      const out = {};
      for (let i = 0; i < keys.length; i += 100) {
        const part = keys.slice(i, i + 100);
        const accs = await ch.read(c => c.getMultipleAccountsInfo(part.map(pda), 'confirmed'));
        part.forEach((k, j) => { try { out[k] = accs[j] && accs[j].owner.equals(ch.program) ? ch.coder.account(name, new Uint8Array(accs[j].data)) : null; } catch { out[k] = null; } });
      }
      return out;
    };
    const notaries = await decodeMany('Notary', this.state.notaries.map(n => n.pubkey), k => ch.notaryPda(k));
    const witnesses = await decodeMany('Witness', this.state.witnesses.map(w => w.pubkey), k => ch.witnessPda(k));
    const tabs = await decodeMany('Tab', [...touched.tabs].filter(k => this.state.tabs[k]), k => new (ch.program.constructor)(k));
    mergeAccounts(this.state, { config, pools, notaries, witnesses, tabs, slot });
  }
}
