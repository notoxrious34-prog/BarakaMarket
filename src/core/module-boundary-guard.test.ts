/**
 * P1 (EB1) — module-boundary gate. RED before the wrap, GREEN after: the
 * money-critical POS surfaces must render inside <ModuleBoundary> so a
 * single module crash degrades to a retry card instead of blanking the till.
 * Same proven pattern as the T2 browser-lane gate and MKT-004 island gate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f: string): string => fs.readFileSync(path.join(root, f), 'utf8');

test('eb1: cart + payment render inside module boundaries (never a blank till)', () => {
  const pos = read('src/components/POS/PosView.tsx');
  assert.ok(pos.includes('<ModuleBoundary'), 'PosView must wrap a module boundary');
  assert.ok(pos.includes('module="pos-cart"'), 'cart lines + totals need module="pos-cart"');
  assert.ok(pos.includes('module="pos-payment"'), 'payment modal needs module="pos-payment"');
  assert.ok(fs.existsSync(path.join(root, 'src/components/Shell/ModuleBoundary.tsx')), 'ModuleBoundary.tsx must exist');
});
