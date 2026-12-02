/* --name value / --flag parsing with env fallbacks, shared by the bins */
export function args(spec, argv = process.argv.slice(2), env = process.env) {
  const out = {};
  for (const [name, { env: e, def, flag }] of Object.entries(spec)) out[name] = flag ? false : (e && env[e]) || def;
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z0-9-]+)$/.exec(argv[i]);
    if (!m) throw new Error(`unexpected argument ${argv[i]}`);
    const name = m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!(name in spec)) throw new Error(`unknown option --${m[1]}`);
    if (spec[name].flag) out[name] = true; else out[name] = argv[++i];
  }
  return out;
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
export const logger = tag => msg => process.stdout.write(`${stamp()} ${tag} ${msg}\n`);
/** runs step() every interval ms until a signal; errors are logged, never fatal */
export async function loop(step, { interval, once, log }) {
  let stop = false;
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true; });
  do {
    try { await step(); } catch (e) { log(`step failed: ${e.code ? e.code + ' ' : ''}${e.message}`); if (once) process.exitCode = 1; }
    if (once) break;
    for (let t = 0; t < interval && !stop; t += 250) await sleep(250);
  } while (!stop);
}
