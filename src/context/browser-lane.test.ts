import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// T2 (ADR-023): single-lane numbering guard. The browser lane must NEVER mint
// fiscal numbers — a regression here would fork the legal sequence.
// P0 split: the sale flow lives in SaleContext — the gate reads ALL context
// modules, so the build breaks wherever a mint sneaks in, not the shop.
const here = path.dirname(fileURLToPath(import.meta.url));
const src = ['AppContext.tsx', 'SessionContext.tsx', 'AdminContext.tsx', 'SaleContext.tsx']
  .map(f => fs.readFileSync(path.join(here, f), 'utf8'))
  .join('\n');

test('t2: browser never mints FACT/T numbers (only Q until T2b)', () => {
  assert.ok(!src.includes("nextBrowserSeq('FACT'"), 'browser mints FACT');
  assert.ok(!src.includes("nextBrowserSeq('T'"), 'browser mints T');
  assert.ok(!src.includes('`FACT-${'), 'template-minted FACT in browser lane');
});

test('t2b: browser never mints Q numbers — server seq is the sole source', () => {
  assert.ok(!src.includes("nextBrowserSeq('Q'"), 'browser mints Q');
  assert.ok(src.includes('DRAFT-Q-'), 'missing DRAFT-Q provisional marker');
});

test('t2: provisional rows carry DRAFT refs (obviously non-fiscal)', () => {
  assert.ok(src.includes('DRAFT-FACT-'), 'missing DRAFT-FACT provisional marker');
  assert.ok(src.includes('DRAFT-T-'), 'missing DRAFT-T provisional marker');
});

test('t2: no sales.length-based numbering anywhere in the lane', () => {
  const code = src.split('\n')
    .map(l => l.replace(/\r$/, '').replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, ''))
    .join('\n');
  assert.ok(!code.includes('sales.length'), 'sales.length-based numbering');
});
