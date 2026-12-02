// The S1 stamp: an apostille with ten numbered fields, drawn in SVG from one receipt. Pure functions (no DOM), so the same
// code draws the home stamp, the receipt page, the OG card (api/card.js, rendered by resvg) and the lab.
//   normalize(apiView)            → the stamp's view of a receipt (adapter over /v1/receipts/:id, CONTRACT §3 + §9)
//   fields(view, { host })        → [{ n, label, value, full }] the ten fields (also used for tables and the ASCII card)
//   stampSVG(view, opts)          → '<svg …>' string; opts.layout 'wide' (860×760) | 'tall' (420×830)
// Ink is a filter (turbulence voids + slight displacement), never a raster. Typed values are crisp text over the ink.
import { esc, group, hashShort, fit, pk } from './fmt.js';

export const PROVIDERS = {
  1: { id: 'anthropic', host: 'api.anthropic.com' },
  2: { id: 'openai', host: 'api.openai.com' },
  3: { id: 'google', host: 'generativelanguage.googleapis.com' },
  4: { id: 'xai', host: 'api.x.ai' },
  5: { id: 'openrouter', host: 'openrouter.ai' },
};
const BY_NAME = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [v.id, { ...v, n: Number(k) }]));

export const LABELS = [
  'Provider', 'Exact model', 'Request (sha-256)', 'Response (sha-256)', 'Provider request id',
  'Between slots', 'Enclave measurement', 'Batch and leaf', 'Witnessed by', 'Verify',
];

/** flags (CONTRACT §3): bit0 streamed, bit1 salted, bit2 published, bit3-4 grade (0 B, 1 A, 2 A+), bit5 upstream_error */
export function decodeFlags(f) {
  f = Number(f) || 0;
  const g = (f >> 3) & 3;
  return { streamed: !!(f & 1), salted: !!(f & 2), published: !!(f & 4), grade: g === 2 ? 'A+' : g === 1 ? 'A' : 'B', upstreamError: !!(f & 32) };
}

/** adapter: whatever /v1 returns → one stable shape for every drawing */
export function normalize(v) {
  if (!v) return null;
  const r = v.receipt || v;
  const flags = decodeFlags(r.flags);
  const pid = Number(r.provider_id) || BY_NAME[v.provider]?.n || 0;
  const prov = PROVIDERS[pid] || BY_NAME[v.provider] || { id: v.provider || 'unknown', host: v.endpoint_host || '' };
  const b = v.batch || null;
  const cos = b ? (Array.isArray(b.cosigns) ? b.cosigns.length : Number(b.cosigns) || 0) : 0;
  return {
    id: String(v.id ?? ''),
    // audit AP-04: the grade shown is the notary's registered grade (API/indexer), never the receipt's own flag bits;
    // with no registered grade in hand the stamp says B, the conservative reading
    grade: v.registered_grade || 'B',
    claimedGrade: flags.grade,
    status: v.status || (b ? (cos >= (b.quorum || 3) ? 'witnessed' : 'batched') : 'promised'),
    provider: prov.id,
    host: v.endpoint_host || prov.host,
    endpoint: v.endpoint || '',
    modelRequested: r.model_requested || '',
    modelReported: r.model_reported || r.model_requested || '',
    requestCommit: r.request_commit || '',
    responseCommit: r.response_commit || '',
    requestIdHash: r.provider_request_id_hash || '',
    tlsSpki: r.tls_spki_hash || '',
    afterSlot: r.after_slot != null ? String(r.after_slot) : '',
    seq: r.batch_seq != null ? String(r.batch_seq) : (b ? String(b.seq) : ''),
    leafIndex: r.leaf_index != null ? Number(r.leaf_index) : null,
    usageIn: Number(r.usage_in) || 0,
    usageOut: Number(r.usage_out) || 0,
    notary: pk(r.notary || v.notary || ''),
    tab: r.tab || '',
    flags,
    batch: b && b.slot != null && b.slot !== '' ? { seq: String(b.seq), slot: String(b.slot), size: Number(b.size) || 0, root: b.root || '', cosigns: cos, quorum: Number(b.quorum) || 3, tx: b.tx || '' } : null,
    measurement: v.measurement || null,
    fault: v.fault || null,
    leaf: v.leaf || '',
    published: v.published || null,
  };
}

/** the ten fields; `full` keeps the untruncated value for tables and copy */
export function fields(s, { host = '', width = 40 } = {}) {
  if (!s) return LABELS.map((label, i) => ({ n: i + 1, label, value: '', full: '' }));
  const asked = s.modelReported && s.modelRequested && s.modelReported !== s.modelRequested
    ? `${s.modelReported} (asked ${s.modelRequested})` : s.modelReported;
  const model = s.modelReported;
  const batched = !!s.batch;
  const between = batched && s.batch.slot
    ? `${group(s.afterSlot)} to ${group(s.batch.slot)}`
    : `after ${group(s.afterSlot)} · batch pending`;
  const m = s.measurement;
  const meas = s.grade === 'B'
    ? 'none: Grade B, our server key'
    : m ? `${m.platform ? m.platform.toLowerCase() + ' ' : ''}${hashShort(m.digest, 1, 1).replace(/ /g, '')}${m.build ? ` (build ${m.build})` : ''}` : 'registered measurement';
  const leaf = s.leafIndex != null ? group(s.leafIndex) : '?';
  const batchLeaf = batched
    ? `${group(s.batch.seq)} · leaf ${leaf} of ${group(s.batch.size)}`
    : `${group(s.seq)} · leaf ${leaf} (promised)`;
  const wit = !batched ? 'after the batch lands'
    : s.batch.cosigns >= s.batch.quorum ? `${s.batch.cosigns} independent keys`
    : `${s.batch.cosigns} of ${s.batch.quorum} so far`;
  const link = `${String(host || '').replace(/^https?:\/\//, '').replace(/\/$/, '')}/r/${s.id}`;
  const full = [
    `${s.provider} · ${s.host}`, asked, s.requestCommit, s.responseCommit, s.requestIdHash,
    between, s.grade !== 'B' && m?.digest ? `${m.platform || ''} ${m.digest}${m.build ? ` build ${m.build}` : ''}`.trim() : meas, batchLeaf, wit, link,
  ];
  const short = [
    full[0], model, hashShort(s.requestCommit), hashShort(s.responseCommit), hashShort(s.requestIdHash),
    between, meas, batchLeaf, wit, link,
  ];
  return LABELS.map((label, i) => ({ n: i + 1, label, value: i === 1 ? cut(short[i], width) : fit(short[i], width), full: full[i] }));
}

const cut = (v, w) => (v.length <= w ? v : `${v.slice(0, w - 1)}\u2026`);

export const footerLine = (s, specimen) => specimen ? 'SPECIMEN · SAMPLE VALUES, NOT A REAL CALL'
  : !s ? 'FORMAT APOSTILLE-1 · ANCHORED ON SOLANA'
  : s.grade === 'B' ? 'GRADE B · OUR SERVER KEY · NOT SEALED HARDWARE'
  : `GRADE ${s.grade} · SEALED HARDWARE · REPRODUCIBLE BUILD`;

const CSS_PALETTE = { ink: 'var(--violet)', type: 'var(--type)', alarm: 'var(--alarm)', inkOpacity: 'var(--ink-opacity)', paper: 'none' };
export const PRINT_LIGHT = { ink: '#3d2f9c', type: '#1b1b1f', alarm: '#b3261e', inkOpacity: '.93', paper: '#e3e9e4', line: '#cdd8d0' };
export const PRINT_DARK = { ink: '#b9b0f2', type: '#ecebf3', alarm: '#ef7469', inkOpacity: '.9', paper: '#16131f', line: '#241f33' };

function inkFilter(id, layout, strength = 1) {
  // voids (fractal noise cut out of the ink) + a slight displacement; lighter on the tall (phone) layout
  const tall = layout === 'tall';
  const holes = tall ? '0 0 0 -1.25 1.33' : '0 0 0 -1.6 1.62';
  const freq = tall ? 1.15 : .9;
  const disp = (tall ? 1.3 : 2.6) * strength;
  return `<filter id="${id}" x="-4%" y="-4%" width="108%" height="108%" color-interpolation-filters="sRGB">`
    + `<feTurbulence type="fractalNoise" baseFrequency="${freq}" numOctaves="2" seed="7" result="n"/>`
    + `<feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${holes}" result="holes"/>`
    + `<feComposite in="SourceGraphic" in2="holes" operator="in" result="a"/>`
    + `<feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="2" seed="3" result="d"/>`
    + `<feDisplacementMap in="a" in2="d" scale="${disp}" xChannelSelector="R" yChannelSelector="G"/>`
    + `</filter>`;
}

const GEOM = {
  wide: {
    w: 860, h: 760, pad: 10, inner: 22, frame: 5, frame2: 1.6, title: { y: 92, size: 74, ls: 14 },
    sub: [{ y: 128, size: 17, text: '(certificate of origin for one AI call · format APOSTILLE-1)' }],
    rule: 150, row0: 196, rowH: 52, labelX: 44, labelSize: 17, valueX: 300, valueDy: 1, valueSize: 21, dashDy: 14, right: 816,
    footer: [{ y: 722, size: 20, ls: 6 }], width: 40,
    wit: { x: 566, y: 583, w: 250, h: 46, rot: -2.5, big: 27 },
  },
  tall: {
    w: 420, h: 830, pad: 6, inner: 15, frame: 4, frame2: 1.3, title: { y: 72, size: 54, ls: 8 },
    sub: [{ y: 98, size: 13, text: '(certificate of origin for one AI call)' }, { y: 115, size: 13, text: 'format APOSTILLE-1' }],
    rule: 132, row0: 162, rowH: 61, labelX: 28, labelSize: 13.5, valueX: 28, valueDy: 24, valueSize: 17, dashDy: 34, right: 392,
    footer: [{ y: 790, size: 13, ls: 3.2 }], width: 35,
    wit: { x: 230, y: 643, w: 162, h: 40, rot: -2.5, big: 20 },
  },
};

/**
 * stampSVG(view, { layout, host, uid, palette, ink, witnessed, className, title })
 * view: normalize(...) output or null (an empty stamp with the labels only)
 */
export function stampSVG(s, opts = {}) {
  const layout = opts.layout === 'tall' ? 'tall' : 'wide';
  const g = GEOM[layout];
  const p = { ...CSS_PALETTE, ...(opts.palette || {}) };
  const uid = opts.uid || 'st';
  const fid = `${uid}-ink`;
  const ink = opts.ink !== false;
  const F = fields(s, { host: opts.host, width: g.width });
  const filt = ink ? ` filter="url(#${fid})"` : '';
  const css = v => String(v).startsWith('var(');
  const style = v => (css(v) ? `style="fill:${v}"` : `fill="${v}"`);
  const strokeStyle = (v, op) => (css(v) || css(op) ? `style="stroke:${v};opacity:${op}"` : `stroke="${v}" opacity="${op}"`);
  const fillInk = style(p.ink);
  const out = [];
  const W = g.w, H = g.h;
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="${esc(opts.className || 'stamp')}" data-layout="${layout}" role="img" aria-label="${esc(opts.title || (s ? `Apostille for ${s.provider} ${s.modelReported}` : 'Apostille stamp'))}">`);
  out.push(`<defs>${ink ? inkFilter(fid, layout) : ''}</defs>`);
  if (p.paper && p.paper !== 'none') out.push(`<rect width="${W}" height="${H}" fill="${p.paper}"/>`);

  // the impression (ink): frames, title, labels, dotted rules, footer
  out.push(`<g class="st-ink"${filt} fill="none" ${strokeStyle(p.ink, p.inkOpacity)}>`);
  out.push(`<rect x="${g.pad}" y="${g.pad}" width="${W - 2 * g.pad}" height="${H - 2 * g.pad}" rx="${layout === 'wide' ? 6 : 5}" stroke-width="${g.frame}"/>`);
  out.push(`<rect x="${g.inner}" y="${g.inner}" width="${W - 2 * g.inner}" height="${H - 2 * g.inner}" rx="3" stroke-width="${g.frame2}"/>`);
  out.push(`<text x="${W / 2}" y="${g.title.y}" text-anchor="middle" font-family="Darker Grotesque" font-weight="900" font-size="${g.title.size}" letter-spacing="${g.title.ls}" ${fillInk} stroke="none">APOSTILLE</text>`);
  for (const t of g.sub) out.push(`<text x="${W / 2}" y="${t.y}" text-anchor="middle" font-family="Courier Prime" font-size="${t.size}" letter-spacing="${layout === 'wide' ? 2 : 1}" ${fillInk} stroke="none">${esc(t.text)}</text>`);
  out.push(`<line x1="${g.inner}" y1="${g.rule}" x2="${W - g.inner}" y2="${g.rule}" stroke-width="${g.frame2}"/>`);
  out.push(`<g font-family="Courier Prime" font-size="${g.labelSize}" ${fillInk} stroke="none">`);
  F.forEach((f, i) => out.push(`<text x="${g.labelX}" y="${g.row0 + i * g.rowH}">${f.n}. ${esc(f.label)}</text>`));
  out.push(`</g><g stroke-width="1" stroke-dasharray="2 4">`);
  F.forEach((f, i) => { const y = g.row0 + i * g.rowH + g.dashDy; out.push(`<line x1="${g.labelX}" y1="${y}" x2="${g.right}" y2="${y}"/>`); });
  out.push(`</g>`);
  const foot = footerLine(s, opts.specimen);
  if (layout === 'tall') {
    const [a, ...rest] = foot.split(' · ');
    out.push(`<text x="${W / 2}" y="${g.footer[0].y - 4}" text-anchor="middle" font-family="Darker Grotesque" font-weight="800" font-size="${g.footer[0].size + 2}" letter-spacing="${g.footer[0].ls}" ${fillInk} stroke="none">${esc(a)}</text>`);
    out.push(`<text x="${W / 2}" y="${g.footer[0].y + 15}" text-anchor="middle" font-family="Darker Grotesque" font-weight="800" font-size="${g.footer[0].size - 1}" letter-spacing="${g.footer[0].ls - 1}" ${fillInk} stroke="none">${esc(rest.join(' · '))}</text>`);
  } else {
    const avail = W - 2 * g.inner - 40, n = foot.length;
    const ls = Math.max(1, Math.min(g.footer[0].ls, (avail - n * g.footer[0].size * .6) / (n - 1))).toFixed(2);
    out.push(`<text x="${W / 2}" y="${g.footer[0].y}" text-anchor="middle" font-family="Darker Grotesque" font-weight="800" font-size="${g.footer[0].size}" letter-spacing="${ls}" ${fillInk} stroke="none">${esc(foot)}</text>`);
  }
  out.push(`</g>`);

  // second impressions sit in the empty right end of one row, never on text: WITNESSED (row 9) when the batch reaches quorum,
  // SPECIMEN on the sample stamp shown before the first real receipt, FAULT PROVEN (alarm ink, in place of WITNESSED)
  const witnessed = !opts.specimen && !(s && s.fault) && (opts.witnessed ?? (s && s.batch && s.batch.cosigns >= s.batch.quorum));
  if (s && witnessed) out.push(secondImpression(g.wit, p, filt, fillInk, strokeStyle, 'WITNESSED', 'st-wit'));
  if (opts.specimen) out.push(secondImpression(g.wit, p, filt, fillInk, strokeStyle, 'SPECIMEN', 'st-wit'));
  if (s && s.fault) {
    const fp = { ...p, ink: p.alarm };
    out.push(secondImpression(g.wit, fp, filt, style(p.alarm), strokeStyle, 'FAULT PROVEN', 'st-fault'));
  }

  // typed values: crisp, on top of the ink
  out.push(`<g class="st-typed" font-family="Courier Prime" font-size="${g.valueSize}" ${style(p.type)}>`);
  F.forEach((f, i) => {
    const y = g.row0 + i * g.rowH + g.valueDy;
    const empty = !s && i === 9 ? 'waiting for the first call' : '';
    const tip = f.full && f.full !== f.value ? `<title>${esc(f.full)}</title>` : '';
    out.push(`<text class="st-v" data-n="${f.n}" x="${g.valueX}" y="${y}" xml:space="preserve">${tip}<tspan class="st-t">${esc(f.value || empty)}</tspan></text>`);
  });
  out.push(`</g></svg>`);
  return out.join('');
}

function secondImpression(w, p, filt, fillInk, strokeStyle, big, cls) {
  const op = String(p.inkOpacity).startsWith('var(') ? '.84' : (Number(p.inkOpacity) * .9).toFixed(2);
  const size = big.length > 10 ? w.big * .82 : w.big;
  return `<g transform="translate(${w.x} ${w.y}) rotate(${w.rot} ${w.w / 2} ${w.h / 2})"><g class="${cls}"><g${filt} fill="none" ${strokeStyle(p.ink, op)}>`
    + `<rect x="0" y="0" width="${w.w}" height="${w.h}" rx="3" stroke-width="${w.big > 24 ? 2.8 : 2.2}"/>`
    + `<rect x="4" y="4" width="${w.w - 8}" height="${w.h - 8}" rx="2" stroke-width=".9"/>`
    + `<text x="${w.w / 2}" y="${w.h / 2 + size * .36}" text-anchor="middle" font-family="Darker Grotesque" font-weight="900" font-size="${size}" letter-spacing="${w.big > 24 ? 5 : 3.5}" ${fillInk} stroke="none">${esc(big)}</text>`
    + `</g></g></g>`;
}

/** the same ten fields as plain text (CLI / MCP / alt text) */
export function stampText(s, opts = {}) {
  const F = fields(s, { host: opts.host, width: 64 });
  const lines = ['APOSTILLE', '(certificate of origin for one AI call · format APOSTILLE-1)', ''];
  for (const f of F) lines.push(`${String(f.n).padStart(2)}. ${f.label.padEnd(31)} ${f.full || f.value}`);
  lines.push('', footerLine(s));
  return lines.join('\n');
}
