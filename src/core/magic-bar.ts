/**
 * P3-MN (magic bar): fuzzy finder over shop actions (Ctrl/Cmd+K).
 *
 * Pure kernel: subsequence scoring with prefix/word-start/consecutive
 * bonuses, arabic-normalized (tashkeel stripped, alef/hamza unified via the
 * shared search-smart normalizer when available — here a light local fold
 * keeps this module dependency-free). Empty query returns the registry
 * order (curated defaults); no match returns [] — the bar never jumps blind.
 */

export interface MagicAction {
  id: string;
  ar: string;
  fr: string;
  keywords: string[];
}

/** Light arabic fold: strip tashkeel + unify alef/hamza/ta-marbuta. */
export function foldAr(s: string): string {
  return s
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

/**
 * Subsequence score (higher = better, 0 = no match). Bonuses: full-string
 * prefix (+60), word-start (+30), consecutive run (+8/char), early position.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = foldAr(query.trim());
  const t = foldAr(text);
  if (!q) return 0;
  if (t.startsWith(q)) return 100 + q.length * 4;
  let score = 0;
  let ti = 0;
  let run = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const idx = t.indexOf(q[qi], ti);
    if (idx === -1) return 0;
    if (idx === ti) {
      run++;
      score += 8;
    } else {
      if (idx === 0 || /[\s\-_/]/.test(t[idx - 1])) score += 30;
      run = 0;
      score += Math.max(1, 10 - idx);
    }
    ti = idx + 1;
  }
  if (run === q.length && q.length > 1) score += 20;
  return score;
}

/** Rank registry actions by best-field score; empty query keeps registry order. */
export function searchMagicBar<T extends MagicAction>(actions: T[], query: string): T[] {
  const q = query.trim();
  if (!q) return [...actions];
  const scored = actions
    .map(a => {
      const fields = [a.ar, a.fr, a.id, ...a.keywords];
      let best = 0;
      for (const f of fields) best = Math.max(best, fuzzyScore(q, f));
      return { a, best };
    })
    .filter(s => s.best > 0)
    .sort((x, y) => y.best - x.best);
  return scored.map(s => s.a);
}
