// Incremental server-sent events parser (WHATWG HTML §9.2.6). Fed raw upstream bytes in whatever chunks the network delivers; emits
// the same events for any split of the same byte stream (the fuzz part checks this), so the assembled response and its commit never
// depend on chunk boundaries. Lines end in CRLF, LF or CR; `data` lines join with LF; comments and unknown fields are ignored; an
// event is dispatched on a blank line; a final event without its blank line is dropped (as browsers do).
export class SseParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    // stream mode keeps a multi-byte character split across chunks intact; ignoreBOM so exactly one leading BOM is removed (below)
    this.dec = new TextDecoder('utf-8', { ignoreBOM: true });
    this.buf = '';
    this.pendingCR = false;
    this.data = [];
    this.event = '';
    this.id = undefined;
    this.first = true;
  }
  push(chunk) { this.feed(this.dec.decode(chunk, { stream: true })); }
  end() { this.feed(this.dec.decode()); }
  feed(text) {
    if (!text) return;
    if (this.first) { if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); this.first = false; }
    let s = this.buf + text;
    let i = 0;
    if (this.pendingCR && s.charCodeAt(0) === 0x0a) i = 1; // CRLF split across chunks
    this.pendingCR = false;
    let start = i;
    for (; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 0x0a || c === 0x0d) {
        this.line(s.slice(start, i));
        if (c === 0x0d) {
          if (i + 1 < s.length) { if (s.charCodeAt(i + 1) === 0x0a) i++; }
          else this.pendingCR = true;
        }
        start = i + 1;
      }
    }
    this.buf = s.slice(start);
  }
  line(l) {
    if (l === '') {
      if (this.data.length) this.onEvent({ event: this.event || 'message', data: this.data.join('\n'), id: this.id });
      this.data = [];
      this.event = '';
      return;
    }
    if (l.charCodeAt(0) === 0x3a) return; // comment
    const k = l.indexOf(':');
    let field = l, value = '';
    if (k >= 0) { field = l.slice(0, k); value = l.slice(k + 1); if (value.charCodeAt(0) === 0x20) value = value.slice(1); }
    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.event = value;
    else if (field === 'id') { if (!value.includes('\0')) this.id = value; }
  }
}
