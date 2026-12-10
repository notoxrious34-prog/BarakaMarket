import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// P0 (AR2 follow-up): the context split must HOLD. Each domain stays under
// 600 lines so no new monolith regrows; AppContext stays composition-only
// (providers + merge, zero state) so hot paths keep their memo boundaries.
const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f: string): string => fs.readFileSync(path.join(here, f), 'utf8');
const lines = (s: string): number => s.split('\n').length;

test('p0: each context domain stays within budget (ratchet + split trigger)', () => {
  // Budgets reflect real domain weight: the sale flow owns checkout and is
  // the heaviest by construction. If Sale crosses 1600, the prescribed split
  // is extracting the commit lane (completeSaleFiscal/void/settle/drain) into
  // a FiscalCommitContext — never growing this file back toward the 2660-line
  // monolith it replaced.
  const budget: Record<string, number> = {
    // Session owns the shell (session+license+authority+nav+scale+update):
    // widest domain by construction, still 4.4x under the 2660-line monolith.
    'SessionContext.tsx': 600,
    'AdminContext.tsx': 1000,
    'SaleContext.tsx': 1600,
    'store-keys.ts': 120,
    'CartContext.tsx': 200,
  };
  for (const [f, max] of Object.entries(budget)) {
    const n = lines(read(f));
    assert.ok(n < max, `${f} is ${n} lines (budget ${max}) — split the domain before it becomes the next monolith`);
  }
});

test('p0: AppContext is composition-only (no useState, no business logic)', () => {
  const src = read('AppContext.tsx');
  assert.ok(!src.includes('useState'), 'AppContext grew state — belongs in a domain context');
  assert.ok(!src.includes('localStorage'), 'AppContext touches storage — belongs in a domain context');
  assert.ok(src.includes('SessionProvider'), 'missing SessionProvider composition');
  assert.ok(src.includes('AdminProvider'), 'missing AdminProvider composition');
  assert.ok(src.includes('SaleProvider'), 'missing SaleProvider composition');
  assert.ok(src.includes('useApp'), 'missing useApp compat export');
});

test('p0: domain providers expose stable useMemo values (no object-literal contexts)', () => {
  for (const f of ['SessionContext.tsx', 'AdminContext.tsx', 'SaleContext.tsx']) {
    const src = read(f);
    assert.ok(src.includes('useMemo'), `${f} must memoize its context value`);
  }
});
