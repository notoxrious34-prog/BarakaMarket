import test from 'node:test';
import assert from 'node:assert/strict';
import { faultStorageKey, moduleFallbackCopy } from './module-fault';

// P1 (EB1): module-fault primitives — keys namespaced per module, fallback
// copy complete in both languages (a boundary must never render a code).
// NOTE: record/read/clear touch sessionStorage (browser-only) and are proven
// live via the iron lane; here we pin the pure, environment-free contract.

test('eb1: fault keys are namespaced per module (no cross-talk)', () => {
  assert.equal(faultStorageKey('pos-cart'), 'baraka_module_fault_pos-cart');
  assert.equal(faultStorageKey('pos-payment'), 'baraka_module_fault_pos-payment');
  assert.notEqual(faultStorageKey('pos-cart'), faultStorageKey('pos-payment'));
});

test('eb1: fallback copy is complete AR + FR (no codes, no blanks)', () => {
  for (const lang of ['ar', 'fr'] as const) {
    const c = moduleFallbackCopy(lang);
    for (const k of ['title', 'sub', 'retry', 'home'] as const) {
      assert.ok(c[k].length > 3, `${lang}.${k} must be a human sentence`);
      assert.ok(!/[_-]{2,}|[a-z_]+\.[a-z_]+/.test(c[k]), `${lang}.${k} must not leak a code`);
    }
  }
  assert.notEqual(moduleFallbackCopy('ar').title, moduleFallbackCopy('fr').title);
});
