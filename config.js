// Site config, read by every page (window.APOSTILLE) and by site/build.mjs (regex over this file).
// CA stays "SOON" until the token exists; then the owner pastes the mint here and pushes (the site shows a copy button).
const CA = "SOON";
// The site's domain once the owner buys one (SPEC §14.1): canonical links, link previews, receipt links. Empty = the host the
// site is served from.
const DOMAIN = "";
// The gateway base URL clients point at (ANTHROPIC_BASE_URL and friends). Empty = the one-setting line shows a placeholder
// with no copy button. Set it once the lead deploys the gateway (or to https://api.<DOMAIN> after the domain).
const API_BASE = "";
// X profile. Stays empty until the owner creates the account (house rule); empty hides the button.
const X = "";
// Public API origin for /v1/* ("" = same origin as the site).
const API = "";
// Program id once deployed (CONTRACT §1).
const PROGRAM = "";
// The notary's post-quantum public key (64 hex characters, printed by gateway/scripts/make-pq-key.mjs). Every verifier pins it;
// while it is empty no receipt verifies.
const PQ_KEY = "";

window.APOSTILLE = { CA, DOMAIN, API_BASE, X, API, PROGRAM, PQ_KEY };
