// The Apostille mark: a square stamp with a double frame and an A, drawn as paths (no font needed: favicon, header, card).
export function markSVG({ size = 32, ink = 'currentColor', bg = 'none', title = '' } = {}) {
  const a = 'M9.2 24.2 14.1 7.8h3.8l4.9 16.4h-3.5l-1.05-3.7h-4.5l-1.05 3.7zM13.6 17.7h3.25L15.22 11.9z';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}"${title ? ` role="img" aria-label="${title}"` : ' aria-hidden="true"'}>`
    + (bg !== 'none' ? `<rect width="32" height="32" rx="6" fill="${bg}"/>` : '')
    + `<rect x="1.6" y="1.6" width="28.8" height="28.8" rx="3" fill="none" stroke="${ink}" stroke-width="2.2"/>`
    + `<rect x="4.6" y="4.6" width="22.8" height="22.8" rx="1.5" fill="none" stroke="${ink}" stroke-width=".9"/>`
    + `<path d="${a}" fill="${ink}" fill-rule="evenodd"/></svg>`;
}

/** favicon: violet on tint, dark-mode aware */
export function faviconSVG() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><style>.i{stroke:#3d2f9c}.f{fill:#3d2f9c}.b{fill:#e3e9e4}@media (prefers-color-scheme:dark){.i{stroke:#b9b0f2}.f{fill:#b9b0f2}.b{fill:#16131f}}</style>`
    + `<rect class="b" width="32" height="32" rx="6"/>`
    + `<rect class="i" x="1.6" y="1.6" width="28.8" height="28.8" rx="3" fill="none" stroke-width="2.2"/>`
    + `<rect class="i" x="4.6" y="4.6" width="22.8" height="22.8" rx="1.5" fill="none" stroke-width=".9"/>`
    + `<path class="f" d="M9.2 24.2 14.1 7.8h3.8l4.9 16.4h-3.5l-1.05-3.7h-4.5l-1.05 3.7zM13.6 17.7h3.25L15.22 11.9z" fill-rule="evenodd"/></svg>`;
}
