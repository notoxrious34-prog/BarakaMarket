/**
 * TASK-MKT-002: the page must never scroll — the root shell locks the viewport
 * (h-dvh + overflow-hidden) and every view owns its inner scroll region.
 * Regression guard: ban min-h-screen on the shell and raw 100vh in views.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f: string): string => fs.readFileSync(path.join(root, f), 'utf8');

test('MKT-002: App shell locks the viewport (h-dvh, no min-h-screen)', () => {
  const src = read('src/App.tsx');
  assert.ok(src.includes('h-dvh overflow-hidden'), 'App root must carry the h-dvh overflow-hidden lock');
  assert.ok(!src.includes('min-h-screen'), 'App shell must not use min-h-screen (page would grow past the viewport)');
  assert.ok(src.includes('<main className="flex-1 flex flex-col overflow-hidden min-h-0">'), 'main must keep the min-h-0 scroll-containment chain');
});

test('MKT-002: views size against the dynamic viewport (100dvh, never 100vh)', () => {
  for (const f of [
    'src/components/POS/PosView.tsx',
    'src/components/Inventory/ProductsStockView.tsx',
    'src/components/Clients/CarnetDetteView.tsx',
    'src/components/Suppliers/SuppliersPurchasesView.tsx',
    'src/components/Reports/DailyZReportView.tsx',
    'src/components/Session/LoginScreen.tsx',
  ]) {
    const src = read(f);
    assert.ok(!src.includes('100vh'), `${f} still sizes against 100vh (mobile browser chrome would clip)`);
  }
  const pos = read('src/components/POS/PosView.tsx');
  assert.ok(pos.includes('100dvh'), 'PosView must size against 100dvh');
});

test('MKT-012: pre-publish audit fixes — light islands dead, dark AA, UHD density', () => {
  // Owner-approved اعتماد list (2026-11-11): L1–L4 light islands, dark
  // slate-500/button fills below AA, UHD-4K density. All fixes live in the
  // html.light remap layer + dark AA nudges (index.css) and 2560px+
  // breakpoints in the desks — never in lane logic.
  const css = read('src/index.css');
  // L1 (POS expense btn) + L4 (Clôture buttons): bg-[#1e293b] stayed dark
  // navy while its text mapped dark → unreadable. Must map to light.
  assert.ok(css.includes('html.light .bg-\\[\\#1e293b\\]'), 'L1+L4: html.light must remap bg-[#1e293b] to a light surface');
  // L2 (expired pills): plain bg-rose-950 never mapped to pastel (only /60 /40 were).
  assert.ok(css.includes('html.light .bg-rose-950'), 'L2: html.light must remap plain bg-rose-950 to pastel');
  // Same family: plain bg-sky-950 (1 usage, text-sky-400).
  assert.ok(css.includes('html.light .bg-sky-950'), 'L2b: html.light must remap plain bg-sky-950 to pastel');
  // L3 (suppliers 81 000 figure): text-amber-200 never mapped daylight.
  assert.ok(css.includes('html.light .text-amber-200'), 'L3: html.light must remap text-amber-200 to amber-800');
  // Dark AA: slate-500 muted text fails on navy/card (3.77–4.03) → #7d8da6 (≥5.3).
  assert.ok(css.includes('#7d8da6'), 'AA-dark: muted text must be lifted to #7d8da6');
  // Dark+light AA: white on amber-600/emerald-600 fails small text (3.19/3.77)
  // → fills deepen to amber-700/emerald-700 (≥5.0), white text kept (identity).
  assert.ok(css.includes('#b45309'), 'AA-fills: amber fills must deepen to amber-700 #b45309');
  // UHD-4K density: deterministic markers + plain CSS media (Tailwind v4.3.3
  // empirically drops min-[2560px]:* here — live probe 2026-11-11).
  const pos = read('src/components/POS/PosView.tsx');
  assert.ok(pos.includes('pos-product-grid'), 'UHD: PosView grid must carry the pos-product-grid marker');
  const ret = read('src/components/Returns/ReturnsView.tsx');
  assert.ok(ret.includes('desk-wide'), 'UHD: ReturnsView must carry the desk-wide marker');
  assert.ok(css.includes('.pos-product-grid { grid-template-columns: repeat(8'), 'UHD: 2560px media must set 8 POS columns');
  assert.ok(css.includes('.desk-wide { max-width: 1760px; }'), 'UHD: 2560px media must widen the desk');
  // Residual (2026-11-11): the last white-text amber gradient CTA (scale
  // simulator) + its hovers. Marker class keeps the black-text amber CTA
  // untouched — same-utility global remaps would break it.
  assert.ok(css.includes('.btn-warm-cta {'), 'AA-residual: warm CTA marker must own its gradient ends');
  const sim = read('src/components/POS/ScaleSimulationModal.tsx');
  assert.ok(sim.includes('btn-warm-cta'), 'AA-residual: scale CTA must carry the btn-warm-cta marker');
});

test('MKT-056: ADR-056 Teal Daylight — light-scope identity, night frozen', () => {
  // Owner-approved 2026-12-10. Every rule below must be html.light-scoped;
  // the dark :root tokens + unscoped AA fills are the frozen night contract.
  const css = read('src/index.css');
  // Primary fills move emerald→teal in light (white text 5.47:1).
  assert.ok(css.includes('html.light .bg-emerald-600,'), 'MKT-056: light must remap bg-emerald-600 (primary fills)');
  assert.ok(css.includes('background-color: #0F766E !important;'), 'MKT-056: teal-700 #0F766E must be the light primary fill');
  // Accent ink moves emerald→teal-800 (7.58:1 on white).
  assert.ok(css.includes('html.light .text-emerald-400 { color: #115E59'), 'MKT-056: light accent ink must be teal-800 #115E59');
  // Hover-rescue: the audit found 20 dark hover fills with no daylight cover.
  assert.ok(css.includes('html.light .hover\\:bg-\\[\\#233145\\]:hover'), 'MKT-056: hover:bg-[#233145] must own a light wash');
  assert.ok(css.includes('html.light .hover\\:bg-\\[\\#2b3a4f\\]:hover'), 'MKT-056: hover:bg-[#2b3a4f] must own a light wash');
  assert.ok(css.includes('background-color: #CCFBF1 !important;'), 'MKT-056: hover rescue wash must be teal-100 #CCFBF1');
  // Night contract: dark tokens + unscoped dark fills untouched by ADR-056.
  assert.ok(css.includes('--accent-emerald: #10b981;'), 'MKT-056: dark :root tokens must stay frozen');
  assert.ok(css.includes('.bg-emerald-600 { background-color: #047857; }'), 'MKT-056: unscoped dark fill must stay #047857');
  assert.ok(!css.includes('html.dark .bg-emerald-600'), 'MKT-056: no html.dark overrides — night needs none');
  // Daylight audit residuals (iron probe 2026-12-10): danger CTAs + TVA badge.
  assert.ok(css.includes('html.light .bg-rose-600,'), 'MKT-056: danger fills must keep white text in light');
  assert.ok(css.includes('html.light .bg-purple-950\\/80,'), 'MKT-056: purple wash must map to pastel in light');
});

test('MKT-011: scroll-dead desks own their scroll region (audit 2026-11-11)', () => {
  // The h-dvh root lock + main[overflow-hidden] mean a view WITHOUT its own
  // overflow-y-auto clips any overflowing content with NO user scroll avenue
  // (document never scrolls; main is not user-scrollable). Ventes proved it:
  // the Duplicata CTA sat 112px below the fold at 1024×650, unreachable.
  const sales = read('src/components/Sales/SalesBookView.tsx');
  assert.ok(
    sales.includes('min-h-0 overflow-y-auto space-y-4'),
    'SalesBookView ROOT must own the scroll region (flex-1 min-h-0 overflow-y-auto space-y-4, like Accounting/Cash) — inner boxes alone left the Duplicata CTA clipped dead',
  );
  // ADR-045 (approved): the Returns desk joins the same contract — 19 drafts
  // clipped 3198px with zero scroll avenue (Retours audit 2026-11-11).
  const ret = read('src/components/Returns/ReturnsView.tsx');
  assert.ok(
    ret.includes('min-h-0 overflow-y-auto'),
    'ReturnsView ROOT must own the scroll region (flex-1 min-h-0 overflow-y-auto) — the stacked desk clipped whole panels dead',
  );
});
