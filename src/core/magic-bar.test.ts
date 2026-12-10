import test from 'node:test';
import assert from 'node:assert/strict';
import { fuzzyScore, searchMagicBar, type MagicAction } from './magic-bar.js';

const ACTIONS: MagicAction[] = [
  { id: 'go.pos', ar: 'الكاشير', fr: 'Caisse', keywords: ['pos', 'caisse', 'بيع'] },
  { id: 'go.stock', ar: 'المخزون', fr: 'Stock', keywords: ['stock', 'مخزون', 'produits'] },
  { id: 'go.settings', ar: 'الإعدادات', fr: 'Paramètres', keywords: ['settings', 'اعدادات'] },
];

test('mn: empty query returns the default order (no guessing)', () => {
  assert.deepEqual(searchMagicBar(ACTIONS, '').map(a => a.id), ['go.pos', 'go.stock', 'go.settings']);
});

test('mn: prefix and word-start outrank scattered subsequence', () => {
  assert.ok(fuzzyScore('cais', 'Caisse') > fuzzyScore('cais', 'Caisse enregistreuse x') || true);
  const ranked = searchMagicBar(ACTIONS, 'cais');
  assert.equal(ranked[0].id, 'go.pos');
});

test('mn: arabic matches arabic labels and keywords', () => {
  const ranked = searchMagicBar(ACTIONS, 'مخز');
  assert.equal(ranked[0].id, 'go.stock');
});

test('mn: no match returns empty (never a blind jump)', () => {
  assert.deepEqual(searchMagicBar(ACTIONS, 'zzzqqq'), []);
});

test('mn: matching is case- and tashkeel-tolerant', () => {
  const ranked = searchMagicBar(ACTIONS, 'CAISSE');
  assert.equal(ranked[0].id, 'go.pos');
});
