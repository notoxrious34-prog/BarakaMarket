/**
 * v1.9.6 — quota-safe persistence.
 *
 * The shop till died (black screen) because persisting the whole sales cache
 * threw QuotaExceededError inside an effect with no boundary. The lane owns
 * the ledger; a cache write must NEVER throw: prune-and-retry on quota,
 * memory-only + explicit signal when storage is unusable. The next boot
 * re-reads whatever fit and the lane verifier re-heals today.
 *
 * Browser-safe (no node imports); storage is injectable for tests.
 *
 * @module core/safe-persist
 */

export interface ResilientOpts {
  storage?: Storage;
  /** Shrink step applied to the payload on each quota hit (e.g. keep newest half). */
  prune?: (value: string) => string;
  /** Max prune retries before giving up to memory-only. */
  rounds?: number;
  onWarn?: (message: string) => void;
}

function warn(opts: ResilientOpts, message: string): void {
  try {
    if (opts.onWarn) opts.onWarn(message);
    else console.warn(message);
  } catch { /* the shield never throws */ }
}

/** Write that never throws. Returns true when the value landed on disk. */
export function resilientSetItem(key: string, value: string, opts: ResilientOpts = {}): boolean {
  const store = opts.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!store) return false;
  let current = value;
  const rounds = opts.rounds ?? 4;
  for (let i = 0; i <= rounds; i += 1) {
    try {
      store.setItem(key, current);
      return true;
    } catch (e) {
      const quota = e instanceof Error && (e.name === 'QuotaExceededError' || /quota/i.test(e.message));
      if (!quota || !opts.prune || i === rounds) {
        warn(opts, `[persist] ${key} unwritten (${e instanceof Error ? e.message : e}) — memory-only, lane stays truth`);
        return false;
      }
      try {
        current = opts.prune(current);
      } catch {
        warn(opts, `[persist] ${key} prune failed — memory-only`);
        return false;
      }
    }
  }
  return false;
}

/** Keep the newest slice of a dated cache (oldest pruned first). Pure. */
export function keepNewestSales<T extends { created_at: string }>(rows: T[], cap: number): T[] {
  if (rows.length <= cap) return rows;
  return [...rows]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, cap);
}
