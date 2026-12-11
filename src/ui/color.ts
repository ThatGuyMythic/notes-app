// Readable text on any colour: dark text on light colours (white, pale yellow…), white on dark ones.

/** Relative brightness 0 (black) – 1 (white) of "#rgb" / "#rrggbb"; null if not a hex colour. */
export function brightness(color: string | null | undefined): number | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color?.trim() ?? '');
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Text colour to put on a filled colour. */
export function inkOn(color: string | null | undefined): string {
  const l = brightness(color);
  return l !== null && l > 0.5 ? '#1d2127' : '#ffffff';
}
