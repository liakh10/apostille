// Lab budget guard (BUILD house rules: real model calls during the build only through a guard, cheapest exact models, a daily cap
// per agent, every call in the shared ledger `_x/flagship3/MODEL_LEDGER.tsv`). Wired into the gateway only in lab mode; a launched
// gateway is BYOK and spends nothing of ours.
import fs from 'node:fs';
import path from 'node:path';

export const PRICES = { // USD per 1M tokens (Anthropic first-party list prices 2026-11; the guard errs high on unknown models)
  'claude-haiku-5-5': { in: 0.10, out: 0.50 },
};
const HEAD = 'at\tbudget_agent\tlineup_agent\tmodel\tin\tout\tcached\tcache_write\tusd\trequest_id\tpurpose\n';

export function maxOutputTokens(body) {
  const g = body?.generationConfig;
  for (const v of [body?.max_tokens, body?.max_completion_tokens, body?.max_output_tokens, g?.maxOutputTokens]) if (Number.isFinite(v)) return v;
  return null;
}

export function labBudget({ ledger, agent = 'gateway', usd = 2, allow = Object.keys(PRICES), purpose = 'apostille gateway lab' }) {
  const spentToday = () => {
    const day = new Date().toISOString().slice(0, 10);
    let s = 0;
    try {
      for (const line of fs.readFileSync(ledger, 'utf8').split('\n').slice(1)) {
        const f = line.split('\t');
        if (f.length > 8 && f[0].startsWith(day) && f[1] === agent) s += Number(f[8]) || 0;
      }
    } catch { /* no ledger yet */ }
    return s;
  };
  return {
    spentToday,
    worst(model, bodyBytes, body) {
      const p = PRICES[model] || { in: 0, out: 0 };
      return ((bodyBytes / 3) * p.in + (maxOutputTokens(body) || 0) * p.out) / 1e6;
    },
    check(model, bodyBytes, body) {
      if (!allow.includes(model)) return `model ${JSON.stringify(model)} is not on the lab allow-list (${allow.join(', ')})`;
      const max = maxOutputTokens(body);
      if (max === null) return 'set a max output tokens field so the worst case is bounded';
      const p = PRICES[model];
      const worst = ((bodyBytes / 3) * p.in + max * p.out) / 1e6;
      const spent = spentToday();
      if (spent + worst > usd) return `spent $${spent.toFixed(4)} today, worst case $${worst.toFixed(4)}, cap $${usd}`;
      return null;
    },
    /** `fallbackUsd`: the call's worst case, booked when the answer reports no usage (an OpenAI-style stream without include_usage). */
    record(model, usage, requestId, fallbackUsd = 0) {
      const p = PRICES[model] || { in: 0, out: 0 };
      let cost = (usage.usageIn * p.in + usage.usageOut * p.out) / 1e6;
      if (!usage.usageIn && !usage.usageOut) cost = fallbackUsd;
      if (!fs.existsSync(ledger)) { fs.mkdirSync(path.dirname(ledger), { recursive: true }); fs.writeFileSync(ledger, HEAD); }
      fs.appendFileSync(ledger, [new Date().toISOString(), agent, '', `anthropic/${model}`, usage.usageIn, usage.usageOut, 0, 0, cost.toFixed(6), requestId || '', purpose].join('\t') + '\n');
      return cost;
    },
  };
}
