import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { formatAuditTs, auditActionMeta, auditEntityLabel } from './audit-display';

// P1 (AU1): audit + timeline speak the operator's language. Timestamps render
// in ar-DZ / fr-FR (Africa/Algiers day), every inventoried action code has an
// AR + FR label, badges use white-on-fill tones (light/dark safe).

test('au1: timestamps format in ar-DZ and fr-FR (Algiers day), garbage passes through', () => {
  const iso = '2026-12-09T14:05:00.000Z'; // 15:05 Algiers
  const ar = formatAuditTs(iso, 'ar');
  assert.ok(ar.includes('15:05'), `ar timestamp must show Algiers time, got: ${ar}`);
  assert.ok(ar.includes('2026'), `ar timestamp must show the year, got: ${ar}`);
  const fr = formatAuditTs(iso, 'fr');
  assert.ok(fr.includes('15:05'), `fr timestamp must show Algiers time, got: ${fr}`);
  assert.ok(fr.includes('09/12/2026') || fr.includes('09-12-2026') || fr.includes('12'), `fr timestamp must show the day, got: ${fr}`);
  assert.equal(formatAuditTs('not-a-date', 'ar'), 'not-a-date');
  assert.equal(formatAuditTs('', 'fr'), '');
});

test('au1: every inventoried action code has AR + FR labels (no raw codes in the UI)', () => {
  const inventoried = [
    'login', 'logout', 'session.lock', 'session.unlock',
    'pin.change', 'pin.create', 'pin.assign', 'pin.unpin',
    'sale.commit', 'sale.adopt', 'sale.void',
    'settlement.commit', 'supplier.pay', 'expense.add',
    'advance.add', 'salary.settle', 'ledger.heal', 'profile.change',
    'license.activate', 'license.unlock', 'license.override',
    'update.install', 'update.check', 'stock.import', 'stock.export',
    'clock.jump',
  ];
  for (const code of inventoried) {
    const m = auditActionMeta(code);
    assert.ok(m.labelAr && !m.labelAr.includes('.'), `${code} needs an Arabic label`);
    assert.ok(m.labelFr && !m.labelFr.includes('.'), `${code} needs a French label`);
  }
});

test('au1: every action code emitted by the source has AR + FR labels', () => {
  // Node-side inventory (no shell): every `action:'x'`/`event:'x'` literal
  // across src+server must resolve to a human label — raw codes leak is a
  // build failure, not a shop complaint.
  const codes = new Set<string>();
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) {
        const text = fs.readFileSync(p, 'utf8');
        for (const m of text.matchAll(/(?:action|event):\s*['"]([a-z._0-9-]+)['"]/g)) codes.add(m[1]);
      }
    }
  };
  walk(path.resolve(process.cwd(), 'src'));
  walk(path.resolve(process.cwd(), 'server'));
  assert.ok(codes.size >= 20, `inventory suspiciously small: ${codes.size}`);
  for (const code of codes) {
    const m = auditActionMeta(code);
    assert.ok(m.labelAr !== code, `${code} has no Arabic label (raw code leaked to UI)`);
    assert.ok(m.labelFr !== code, `${code} has no French label (raw code leaked to UI)`);
  }
});

test('au1: unknown codes fall back to the raw code (never blank), tones stay in the allowlist', () => {
  const tones = new Set(['money', 'danger', 'warn', 'info', 'muted']);
  const m = auditActionMeta('something.new-cool_thing');
  assert.equal(m.labelAr, 'something.new-cool_thing');
  assert.equal(m.labelFr, 'something.new-cool_thing');
  assert.ok(tones.has(m.tone), `tone must be allowlisted, got: ${m.tone}`);
  for (const code of ['sale.commit', 'sale.void', 'login', 'clock.jump', 'profile.change']) {
    assert.ok(tones.has(auditActionMeta(code).tone), `${code} tone allowlisted`);
  }
});

test('au1: empty entities render as an em-dash placeholder (never a blank cell)', () => {
  assert.equal(auditEntityLabel(null, null), '—');
  assert.equal(auditEntityLabel('', ''), '—');
  assert.equal(auditEntityLabel('sale', '42'), 'sale:42');
});
