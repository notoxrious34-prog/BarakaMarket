/**
 * v1.9.6 — quota-safe persistence (RED).
 * The shop till died with a black screen because persisting the whole sales
 * cache threw QuotaExceededError inside an effect with no boundary.
 * The lane owns the ledger; the cache write must NEVER throw: prune-and-retry
 * on quota, memory-only + explicit signal when storage is unusable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepNewestSales, resilientSetItem } from './safe-persist.js';

const sale = (inv: string, day: string) => ({ invoice_number: inv, created_at: day });

test('v1.9.6: keepNewestSales keeps the newest half by created_at (oldest pruned first)', () => {
  const rows = ['01', '02', '03', '04'].map(d => sale(`F${d}`, `2026-12-${d}T10:00:00Z`));
  const kept = keepNewestSales(rows as never[], 2);
  assert.deepEqual(kept.map((s: { invoice_number: string }) => s.invoice_number), ['F04', 'F03']);
});

test('v1.9.6: resilientSetItem retries pruned on quota and never throws', () => {
  let calls = 0;
  const quota = new Error('quota');
  quota.name = 'QuotaExceededError';
  const store = new Map<string, string>();
  const storage = {
    setItem: (k: string, v: string) => {
      calls += 1;
      if (v.length > 10) throw quota; // full shelf: only the pruned write fits
      store.set(k, v);
    },
  };
  const ok = resilientSetItem('k', '0123456789-LONG', {
    storage: storage as unknown as Storage,
    prune: (v: string) => v.slice(0, 5),
  });
  assert.equal(ok, true);
  assert.equal(store.get('k'), '01234');
  assert.ok(calls >= 2);
});

test('v1.9.6: resilientSetItem stays memory-only (false, no throw) when storage is unusable', () => {
  const dead = { setItem: () => { throw new Error('denied'); } };
  const ok = resilientSetItem('k', 'value', { storage: dead as unknown as Storage });
  assert.equal(ok, false);
});
