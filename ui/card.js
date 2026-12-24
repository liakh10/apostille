// The 1200×630 card (OG image, "Card image" download, X posts): the stamp of one receipt on security tint, and the one line
// that says what it is. Pure SVG string; api/card.js rasterises it with resvg, the browser can show it as is.
import { stampSVG, normalize } from './stamp.js';
import { SPECIMEN } from './specimen.js';
export { SPECIMEN };
import { esc, group, fit, publicHost } from './fmt.js';

export const CARD_W = 1200, CARD_H = 630;

const PALETTE = { ink: '#3d2f9c', type: '#1b1b1f', alarm: '#b3261e', inkOpacity: '.93', paper: 'none' };

function tint() {
  // the security tint: fine wavy lines (same pattern as the site ground)
  return `<defs><pattern id="tw" width="60" height="9" patternUnits="userSpaceOnUse"><path d="M0 4.5Q15 0 30 4.5T60 4.5" fill="none" stroke="#cdd8d0" stroke-width=".7"/></pattern></defs>`
    + `<rect width="${CARD_W}" height="${CARD_H}" fill="#e3e9e4"/><rect width="${CARD_W}" height="${CARD_H}" fill="url(#tw)"/>`;
}

/** view: a /v1 receipt (or null for the site card); host: the domain printed in field 10 */
export function cardSVG(view, { host: rawHost = '', registeredGrade, specimen = false } = {}) {
  const host = publicHost(rawHost);
  const s = view ? normalize({ ...view, registered_grade: registeredGrade || view.registered_grade }) : null;
  const stamp = stampSVG(s, { layout: 'wide', uid: 'cd', host, palette: PALETTE, specimen })
    .replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const scale = 0.735;   // 860×760 → 632×559
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">`, tint()];
  out.push(`<g transform="translate(44 40) rotate(-1.4 316 280) scale(${scale})">${stamp}</g>`);
  const x = 730;
  const D = 'font-family="Darker Grotesque"';
  const M = 'font-family="Courier Prime"';
  if (!s) {
    out.push(`<text x="${x}" y="150" ${D} font-weight="900" font-size="30" letter-spacing="2" fill="#1b1b1f">POST-QUANTUM APOSTILLE</text>`);
    out.push(`<text x="${x}" y="250" ${D} font-weight="900" font-size="64" fill="#1b1b1f">Every AI call</text>`);
    out.push(`<text x="${x}" y="314" ${D} font-weight="900" font-size="64" fill="#1b1b1f">comes back</text>`);
    out.push(`<text x="${x}" y="378" ${D} font-weight="900" font-size="64" fill="#3d2f9c">signed twice</text>`);
    out.push(`<text x="${x}" y="456" ${M} font-size="19" fill="#5d6862">two signatures, one of them</text>`);
    out.push(`<text x="${x}" y="482" ${M} font-size="19" fill="#5d6862">built from hashes alone</text>`);
    if (host) out.push(`<text x="${x}" y="566" ${M} font-weight="700" font-size="22" fill="#3d2f9c">${esc(host)}</text>`);
  } else {
    const model = fit(s.modelReported, 30);
    const msize = Math.min(58, Math.floor(430 / (model.length * .6)));
    out.push(`<text x="${x}" y="120" ${D} font-weight="800" font-size="22" letter-spacing="2.6" fill="#5d6862">${specimen ? 'SPECIMEN, NOT A REAL CALL' : 'SEALED AI CALL'}</text>`);
    out.push(`<text x="${x}" y="190" ${D} font-weight="900" font-size="${msize}" fill="#1b1b1f">${esc(model)}</text>`);
    out.push(`<text x="${x}" y="232" ${M} font-size="21" fill="#1b1b1f">${esc(s.provider)} · ${group(s.usageIn + s.usageOut)} tokens</text>`);
    const lines = [
      ['Grade', s.grade === 'B' ? 'B, our server key' : `${s.grade}, sealed hardware`],
      ['Batch', s.batch ? `${group(s.batch.seq)} at slot ${group(s.batch.slot)}` : `${group(s.seq)}, pending`],
      ['Witnesses', s.batch ? `${s.batch.cosigns} of quorum ${s.batch.quorum}` : 'after the batch'],
    ];
    lines.forEach(([k, v], i) => {
      const y = 316 + i * 58;
      out.push(`<text x="${x}" y="${y}" ${D} font-weight="800" font-size="18" letter-spacing="2.2" fill="#5d6862">${esc(k.toUpperCase())}</text>`);
      out.push(`<text x="${x}" y="${y + 26}" ${M} font-size="21" fill="#1b1b1f">${esc(v)}</text>`);
    });
    out.push(`<line x1="${x}" y1="512" x2="1150" y2="512" stroke="#1b1b1f" stroke-width="1.5"/>`);
    out.push(`<text x="${x}" y="556" ${D} font-weight="800" font-size="18" letter-spacing="2.2" fill="#5d6862">VERIFY IT YOURSELF</text>`);
    out.push(`<text x="${x}" y="586" ${M} font-weight="700" font-size="${(host.length + 3 + s.id.length) > 28 ? 17 : 21}" fill="#3d2f9c">${esc(`${host}/r/${s.id}`)}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}
