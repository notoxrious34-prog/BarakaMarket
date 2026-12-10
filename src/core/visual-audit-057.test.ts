/**
 * ADR-057 (2026-12-10): live visual audit — every REAL finding ships a
 * static regression assertion (MKT-056 style). Vision-OCR noise
 * (underscores, double-dash dates, Rapide-F1, Space double-binding,
 * PIN dots, `#/N`, NIF wording, step-3 scroll) is documented in the ADR
 * and deliberately NOT asserted — asserting noise would fossilize it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f: string): string => fs.readFileSync(path.join(root, f), 'utf8');

test('MKT-057 R1: Z TVA +/- amounts are bidi-isolated (no DZD 0+ scramble)', () => {
  const src = read('src/components/Reports/DailyZReportView.tsx');
  assert.ok(src.includes('mkt-warm-ink">+{formatDZD(zReport.tva_9_amount)}'), 'TVA9 +amount must be ltr-isolated with warm ink');
  assert.ok(src.includes('mkt-cool-ink">+{formatDZD(zReport.tva_19_amount)}'), 'TVA19 +amount must be ltr-isolated with cool ink');
  assert.ok(src.includes('<span dir="ltr"'), 'Z amounts use the PosFiscalTotals precedent pattern');
});

test('MKT-057 R14: Z money shows millimes (2 decimals, fiscal coherence)', () => {
  const src = read('src/components/Reports/DailyZReportView.tsx');
  assert.ok(!src.includes('formatDZD(zReport.total_ttc, false)'), 'TTC KPI must not hide decimals');
  assert.ok(!src.includes('formatDZD(zReport.tva_19_base, false)'), 'TVA19 base must not hide decimals');
  assert.ok(src.includes('{formatDZD(zReport.total_ttc)}'), 'TTC KPI uses default decimals');
});

test('MKT-057 R3/R4/R5: supplier debt surfaces carry daylight hooks, name wraps', () => {
  const src = read('src/components/Suppliers/SuppliersPurchasesView.tsx');
  assert.ok(src.includes('mkt-debt-summary'), 'debt summary card must carry the daylight hook');
  assert.ok(src.includes('mkt-debt-badge'), 'debt badges must carry the daylight hook');
  assert.ok(src.includes('mkt-supplier-selected'), 'selected supplier must carry the daylight hook');
  assert.ok(!src.includes('text-xs font-bold text-white truncate'), 'supplier name must not truncate (CEVITAL case)');
  assert.ok(src.includes('whitespace-nowrap" dir="ltr"'), 'current-due figure must not wrap DZD alone');
  assert.ok(!src.includes('formatDZD(sup.balance_due, false)'), 'badge money shows millimes');
  const css = read('src/index.css');
  for (const hook of ['.mkt-debt-summary', '.mkt-debt-badge', '.mkt-supplier-selected', '.mkt-warm-ink', '.mkt-cool-ink', '.mkt-nif-value']) {
    assert.ok(css.includes(`html.light ${hook}`), `index.css must map ${hook} under html.light (night untouched)`);
  }
  assert.ok(!css.includes('html.dark .mkt-'), 'no html.dark overrides — night stays frozen');
});

test('MKT-057 R6/R7/R9: RTL money and phone fields are bidi-isolated', () => {
  const sup = read('src/components/Suppliers/SuppliersPurchasesView.tsx');
  assert.ok(sup.includes('text-end text-slate-300" dir="ltr"'), 'bon buy-price cells must be ltr');
  assert.ok(sup.includes('text-end font-bold text-slate-100" dir="ltr"'), 'bon total cells must be ltr');
  const store = read('src/components/Settings/StoreProfileView.tsx');
  assert.ok(store.includes('dir="ltr"') && store.includes('value={form.phone}'), 'settings phone input must be ltr');
  assert.ok(store.includes('mkt-nif-value'), 'NIF value must carry the daylight ink hook');
  const lic = read('src/components/License/LicenseManagerView.tsx');
  assert.ok(lic.includes('Téléphone / WhatsApp: +213 770 80 70 05</p>') && lic.includes('dir="ltr">📞'), 'license contact phone must be ltr-isolated');
});

test('MKT-057 R10/R13: navbar labels are honest and localized', () => {
  const nav = read('src/components/Navbar.tsx');
  assert.ok(!nav.includes('(F9)'), 'orphaned (F9) label must be gone — F9 is pos.credit only');
  assert.ok(nav.includes("'مالك'") && nav.includes("'Gérant'"), 'role chip must be localized, never raw `owner`');
  const app = read('src/App.tsx');
  assert.ok(!app.includes('(${session.role})'), 'footer must not print the raw role');
  assert.ok(app.includes("'Caissier'"), 'footer role must be localized in FR');
});

test('MKT-057 R11/R12: tabs fade + grouped grams + short placeholders', () => {
  const pos = read('src/components/POS/PosView.tsx');
  assert.ok(pos.includes('tabs-fade'), 'category row must fade at the overflow edge');
  assert.ok(pos.includes('Scanner code-barres / code balance (F1)'), 'FR scan placeholder must fit the field');
  const css = read('src/index.css');
  assert.ok(css.includes('.tabs-fade'), 'tabs-fade mask must exist (theme-neutral, both modes safe)');
  const disp = read('src/core/display.ts');
  assert.ok(disp.includes("replace(/\\B(?=(\\d{3})+(?!\\d))/g, ' ')"), 'formatGrams must group thousands like formatDZD');
});

test('MKT-057: daylight contrast covers the new inks', () => {
  const script = read('scripts/check-contrast.mjs');
  for (const hex of ['#92400e', '#5b21b6']) {
    assert.ok(script.includes(hex), `check-contrast must gate ${hex}`);
  }
});
