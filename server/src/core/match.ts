// The one place text is folded for comparing. Everything that asks "is this
// the same name?" uses these, so every feature agrees on the answer.

/** Folds case, width and spacing: "The  Beatles " and "the beatles" compare equal. */
export const nameKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** Sort key: leading article dropped ("The Fixture Band" sorts under F). */
export const sortKey = (s: string) => nameKey(s).replace(/^(the|a|an)\s+/, '');

/**
 * Turns what a person typed into an FTS5 query: each word must appear, the
 * last letters of each may still be missing ("beat" finds "Beatles").
 */
export function searchQuery(q: string): string {
  const words = q
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
  return words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
}
