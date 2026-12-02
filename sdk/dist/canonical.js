/**
 * Commitments to what was asked and what came back (CONTRACT §4 is the gateway's: which fields are stripped per provider).
 * This module holds the parts every provider shares: RFC 8785 JSON Canonicalization (JCS) and the salted commit.
 */
import { concat, fromHex, sha256, toHex, utf8 } from "./bytes.js";
function jcsString(s) {
    return JSON.stringify(s); // ES2019+ JSON.stringify escapes exactly as RFC 8785 §3.2.2.2 asks (lone surrogates as \u escapes)
}
function jcsNumber(n) {
    if (!Number.isFinite(n))
        throw new Error("JCS: NaN and Infinity are not JSON");
    return Object.is(n, -0) ? "0" : String(n); // ES Number::toString is the RFC 8785 §3.2.2.3 form
}
/** RFC 8785 serialisation of a parsed JSON value. Keys sort by UTF-16 code units (JS default sort). */
export function jcs(v) {
    if (v === null)
        return "null";
    switch (typeof v) {
        case "boolean": return v ? "true" : "false";
        case "number": return jcsNumber(v);
        case "string": return jcsString(v);
        case "object": {
            if (Array.isArray(v))
                return `[${v.map((x) => jcs(x === undefined ? null : x)).join(",")}]`;
            const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
            return `{${keys.map((k) => `${jcsString(k)}:${jcs(v[k])}`).join(",")}}`;
        }
    }
    throw new Error(`JCS: cannot serialise ${typeof v}`);
}
export function jcsBytes(v) {
    return utf8(jcs(v));
}
/**
 * Strict JSON (gateway §4 and audit AP-08): refuses duplicate keys, integers beyond ±(2^53 − 1), non-finite numbers and lone
 * surrogates, so two bodies a provider would read differently can never share one commit.
 */
export function parseStrictJson(text) {
    let i = 0;
    const err = (m) => {
        throw new Error(`strict JSON: ${m} at ${i}`);
    };
    const ws = () => {
        while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r"))
            i++;
    };
    const str = () => {
        const start = i;
        i++;
        while (i < text.length && text[i] !== '"') {
            if (text[i] === "\\")
                i++;
            else if (text.charCodeAt(i) < 0x20)
                err("control character in string");
            i++;
        }
        if (i >= text.length)
            err("unterminated string");
        i++;
        const v = JSON.parse(text.slice(start, i));
        for (let k = 0; k < v.length; k++) {
            const c = v.charCodeAt(k);
            if (c >= 0xd800 && c <= 0xdbff) {
                const d = v.charCodeAt(k + 1);
                if (!(d >= 0xdc00 && d <= 0xdfff))
                    err("lone surrogate");
                k++;
            }
            else if (c >= 0xdc00 && c <= 0xdfff)
                err("lone surrogate");
        }
        return v;
    };
    const num = () => {
        const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
        if (!m)
            err("bad number");
        i += m[0].length;
        const n = Number(m[0]);
        if (!Number.isFinite(n))
            err("number out of range");
        // audit AP-23: an integral value beyond ±(2^53 − 1) is refused in any notation (12345678901234567890e0 included)
        if (Number.isInteger(n) && !Number.isSafeInteger(n))
            err("integer beyond 2^53");
        return n;
    };
    const val = (depth) => {
        if (depth > 128)
            err("nesting deeper than 128");
        ws();
        const c = text[i];
        if (c === "{") {
            i++;
            const o = Object.create(null);
            const seen = new Set();
            ws();
            if (text[i] === "}")
                return i++, { ...o };
            for (;;) {
                ws();
                if (text[i] !== '"')
                    err("expected a key");
                const k = str();
                if (seen.has(k))
                    err(`duplicate key "${k}"`);
                seen.add(k);
                ws();
                if (text[i++] !== ":")
                    err("expected :");
                o[k] = val(depth + 1);
                ws();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "}") {
                    i++;
                    break;
                }
                err("expected , or }");
            }
            return { ...o };
        }
        if (c === "[") {
            i++;
            const a = [];
            ws();
            if (text[i] === "]")
                return i++, a;
            for (;;) {
                a.push(val(depth + 1));
                ws();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "]") {
                    i++;
                    break;
                }
                err("expected , or ]");
            }
            return a;
        }
        if (c === '"')
            return str();
        if (text.startsWith("true", i))
            return (i += 4), true;
        if (text.startsWith("false", i))
            return (i += 5), false;
        if (text.startsWith("null", i))
            return (i += 4), null;
        return num();
    };
    const v = val(0);
    ws();
    if (i !== text.length)
        err("trailing characters");
    return v;
}
export const TAG_REQ = "APOSTILLE-REQ-1";
export const TAG_RESP = "APOSTILLE-RESP-1";
export const SALT_LEN = 32;
function saltBytes(salt) {
    const s = typeof salt === "string" ? fromHex(salt) : salt;
    if (s.length !== SALT_LEN)
        throw new Error(`a salt is exactly ${SALT_LEN} bytes (32 zero bytes when unsalted)`);
    return s;
}
function canonicalBytes(canonical) {
    if (canonical instanceof Uint8Array)
        return canonical;
    if (typeof canonical === "string")
        return jcsBytes(parseStrictJson(canonical));
    return jcsBytes(canonical);
}
/**
 * Untagged commit = sha256(salt[32] ‖ canonical bytes). `canonical` may be bytes (taken as they are), a JSON string (parsed
 * strictly, then JCS) or a parsed value (JCS).
 */
export async function commit(salt, canonical) {
    return toHex(await sha256(concat(saltBytes(salt), canonicalBytes(canonical))));
}
/** Domain-separated commits (audit AP-09b): sha256("APOSTILLE-REQ-1" ‖ salt[32] ‖ canonical_request), same with "APOSTILLE-RESP-1". */
export async function requestCommit(salt, canonical) {
    return toHex(await sha256(concat(utf8(TAG_REQ), saltBytes(salt), canonicalBytes(canonical))));
}
export async function responseCommit(salt, canonical) {
    return toHex(await sha256(concat(utf8(TAG_RESP), saltBytes(salt), canonicalBytes(canonical))));
}
/** A fresh 32-byte salt (the gateway makes one per call and hands it only to the caller). */
export function newSalt() {
    const b = new Uint8Array(32);
    globalThis.crypto.getRandomValues(b);
    return toHex(b);
}
