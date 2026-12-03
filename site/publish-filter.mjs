// What /reports leaves out (owner's rule 2026-12-03): the site does not talk about closing the program. The mechanism exists and
// is in the repository; the public pages do not dwell on it. Applied at build time to the report sources; the files are untouched.
//   finding hidden whole      its title, where, problem or fix is about closing the program
//   markdown                  a section whose finding heading is about it goes whole; a topic in a heading list is struck;
//                             table rows, list items, code lines and sentences that mention it are left out, and so is every
//                             reference to a hidden finding id. Nothing is renumbered.
export const CLOSE_RE = /wind[- ]?downs?|close_config|close_begin|closing|close the program/i;

const ID_RE = /\b(?:AP|A2|FZ)-\d{2}\b/;
const about = (...parts) => parts.some(p => CLOSE_RE.test(String(p ?? '')));

/** a finding from audit/findings.json: null when hidden, else a copy whose list fields lose the lines that mention closing */
export function publishFinding(f) {
  if (about(f.title, f.where, f.problem, f.fix)) return null;
  const keep = a => (Array.isArray(a) ? a.filter(x => !about(x)) : a);
  const progress = f.progress && typeof f.progress === 'object'
    ? Object.fromEntries(Object.entries(f.progress).filter(([, v]) => !about(v))) : f.progress;
  return { ...f, proof: keep(f.proof), history: keep(f.history), progress };
}

const stripIds = (line, ids) => {
  let s = line;
  for (const id of ids) s = s.replace(new RegExp(`(,\\s*)?\\b${id}\\b(\\s*\\([^()]*\\))?`, 'g'), '');
  return s.replace(/:\s*,\s*/g, ': ').replace(/\(\s*,\s*/g, '(');
};

function sentences(text) {
  // a paragraph joined into one line, split after . ! ? before a capital, a backtick, a digit or an opening bracket
  return text.split(/(?<=[.!?])\s+(?=[A-Z`*(\d])/);
}

/** returns { md, hidden: [ids] } */
export function filterMarkdown(src) {
  const lines = String(src).replace(/\r\n/g, '\n').split('\n');
  // pass 1: ids of findings that are about closing (finding headings and table rows led by an id)
  const hidden = new Set();
  for (const l of lines) {
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h && ID_RE.test(h[1].split(/\s/)[0]) && CLOSE_RE.test(h[1])) hidden.add(h[1].match(ID_RE)[0]);
    const row = /^\|\s*([A-Z0-9]+-\d{2})\s*\|/.exec(l);
    if (row && CLOSE_RE.test(l)) hidden.add(row[1]);
  }
  const ids = [...hidden];
  const mentionsHidden = l => ids.some(id => new RegExp(`\\b${id}\\b`).test(l));
  // pass 2
  const out = [];
  let skipLevel = 0, fence = false, para = [];
  const flush = () => {
    if (!para.length) return;
    const text = para.join(' ');
    const kept = sentences(stripIds(text, ids)).filter(s => !CLOSE_RE.test(s));
    if (kept.length) out.push(kept.join(' '));
    para = [];
  };
  for (const l of lines) {
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (!fence && h) {
      flush();
      const level = h[1].length;
      if (skipLevel && level > skipLevel) continue;
      skipLevel = 0;
      const first = h[2].split(/\s/)[0];
      if ((ID_RE.test(first) && (CLOSE_RE.test(h[2]) || mentionsHidden(first)))) { skipLevel = level; continue; }
      if (CLOSE_RE.test(h[2])) {
        // "lives, exemption, CPI, wind-down": strike the topic; a heading that is only about it goes with its section
        const struck = h[2].replace(/(,\s*|\s+and\s+)?[^,:]*?(wind[- ]?downs?|closing|close the program)[^,]*/i, '').trim();
        if (!struck || struck.endsWith(':')) { skipLevel = level; continue; }
        out.push(`${h[1]} ${struck}`);
        continue;
      }
      out.push(l);
      continue;
    }
    if (skipLevel) continue;
    if (/^\s*(```|~~~)/.test(l)) { flush(); fence = !fence; out.push(l); continue; }
    if (fence) { if (!CLOSE_RE.test(l)) out.push(l); continue; }
    if (/^\s*\|/.test(l)) {
      flush();
      const lead = /^\|\s*([A-Z0-9]+-\d{2})\s*\|/.exec(l);
      if (lead && hidden.has(lead[1])) continue;
      // a row whose label is about it goes; elsewhere only the "; clause" of a cell that mentions it
      const cells = l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
      if (CLOSE_RE.test(cells[0])) continue;
      const kept = cells.map(c => c.split(/;\s+/).filter(x => !CLOSE_RE.test(x)).join('; '));
      if (kept.some((c, i) => !c.trim() && cells[i].trim())) continue;
      out.push(stripIds(`|${kept.join('|')}|`, ids));
      continue;
    }
    const item = /^(\s*)([-*+]|\d+\.)\s+/.exec(l);
    if (item || !l.trim()) {
      flush();
      if (!l.trim()) { out.push(l); continue; }
      para = [l];   // a list item is its own paragraph (continuation lines join it)
      continue;
    }
    para.push(para.length ? l.trim() : l);
  }
  flush();
  return { md: out.join('\n').replace(/\n{3,}/g, '\n\n'), hidden: ids };
}
