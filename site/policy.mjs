/**
 * What the pages of the site may load: their own files, and what they have made themselves. GitHub Pages sends no
 * headers of ours, so this goes into each page.
 * @param {string[]} scripts What else may run: the hash of a script inside the page, or an address.
 */
export function policy(scripts) {
  return [
    "default-src 'self'", "connect-src 'self' blob:", "img-src 'self' data: blob:", "media-src 'self' blob:", "style-src 'self' 'unsafe-inline'",
    ["script-src 'self'", ...scripts].join(' '), "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; ');
}
