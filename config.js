// Site config, read by every page (window.APOSTILLE) and by site/build.mjs (regex over this file).
// CA stays "SOON" until the token exists; then the owner pastes the mint here and pushes (the site shows a copy button).
const CA = "SOON";
// The domain the owner buys (SPEC §14.1). Used for the one-setting line, canonical links and receipt links.
const DOMAIN = "apostille.ai";
// X profile (SPEC §14.1 default). Empty hides the button.
const X = "https://x.com/apostillesol";
// Public API origin for /v1/* ("" = same origin as the site).
const API = "";
// Program id once deployed (CONTRACT §1).
const PROGRAM = "";

window.APOSTILLE = { CA, DOMAIN, X, API, PROGRAM };
