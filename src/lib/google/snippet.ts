const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** An email's preview as plain text: Gmail sends it HTML-escaped ("Don&#39;t").
 *  One pass, so an escaped "&amp;#39;" comes out as "&#39;", as it was written. */
export function snippetText(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, dec, hex, name) => {
      if (name) return NAMED[String(name).toLowerCase()];
      const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      // Anything else is no character, and String.fromCodePoint would throw.
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .trim();
}
