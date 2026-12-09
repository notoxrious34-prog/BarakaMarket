/**
 * ADR-054 — ledger reconciliation authority (RED: module does not exist yet).
 * The lane is the system of record; memory is a display cache. These tests
 * pin: exact centimes→DZD mapping, adoption of lane-only rows by invoice,
 * CANCELLED adoption as visible journal rows, never-duplicate, fingerprint.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  laneRowToSale, reconcileDaySales, dayFingerprint, mergeLaneSalesInto,
  validateSalesRange, type LaneSaleFull,
} from './sales-ledger.js';
import type { Sale } from '../types/index.js';

const lane = (inv: string, ttcCt: number, status = 'COMPLETED', items = 1): LaneSaleFull => ({
  sale: {
    id: '9a4c1b2c-0000-4000-8000-000000000001', invoice_number: inv, ticket_number: inv.replace('FACT', 'T'),
    cashier_id: 'c1', cashier_name: 'Mourad', client_id: null, client_name: null,
    client_nif: null, client_nis: null, client_rc: null, client_ai: null, client_address: null,
    total_ht_ct: 49000, total_tva_ct: 0, timbre_ct: 0, total_ttc_ct: ttcCt,
    tva0_base_ct: 49000, tva0_amt_ct: 0, tva0_ttc_ct: 49000,
    tva9_base_ct: 0, tva9_amt_ct: 0, tva9_ttc_ct: 0,
    tva19_base_ct: 0, tva19_amt_ct: 0, tva19_ttc_ct: 0,
    payment_method: 'ESPECES', tva_enabled: 1, timbre_enabled: 1,
    amount_paid_ct: ttcCt, amount_returned_ct: 0, status,
    is_facture: 0, created_at: '2026-12-05T11:11:51.916Z', client_sale_id: `key-${inv}`,
  },
  items: Array.from({ length: items }, (_, i) => ({
    product_id: 9101, barcode: '', name_fr: 'OEUF', name_ar: 'بيض',
    unit_price_ct: 30000, qty_milli: 1000, unit: 'PIECE' as const, tva_rate: 0,
    discount_bp: 0, line_ht_ct: 30000, line_tva_ct: 0, line_ttc_ct: 30000,
    _i: i,
  })).map(({ _i, ...r }) => r),
});

const mem = (inv: string): Sale => ({
  id: `mem-${inv}`, invoice_number: inv, ticket_number: inv.replace('FACT', 'T'),
  cashier_id: 'c1', cashier_name: 'Mourad', items: [], total_ht: 490,
  tva_breakdown: {
    0: { rate: 0, base_ht: 490, tva_amount: 0, total_ttc: 490 },
    9: { rate: 9, base_ht: 0, tva_amount: 0, total_ttc: 0 },
    19: { rate: 19, base_ht: 0, tva_amount: 0, total_ttc: 0 },
  },
  total_tva: 0, timbre_fiscal: 10, total_ttc: 500, payment_method: 'ESPECES', amount_paid: 500,
  amount_returned: 0, status: 'COMPLETED', created_at: '2026-12-05T11:11:51.916Z',
});

test('ADR-054: lane row maps to Sale with exact centimes→DZD (no float drift)', () => {
  const s = laneRowToSale(lane('FACT-2026-000043', 49000));
  assert.equal(s.invoice_number, 'FACT-2026-000043');
  assert.equal(s.total_ttc, 490);
  assert.equal(s.total_ht, 490);
  assert.equal(s.timbre_fiscal, 0);
  assert.equal(s.is_provisional, false);
  assert.equal(s.status, 'COMPLETED');
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].quantity, 1);
  assert.equal(s.items[0].unit_price_ttc, 300);
  assert.equal(s.tva_breakdown[0].base_ht, 490);
});

test('ADR-054: reconcile adopts lane-only rows, skips memory-known (the 11-sale gap)', () => {
  const memory = [mem('FACT-2026-000043'), mem('FACT-2026-000044')];
  const laneRows = [
    lane('FACT-2026-000043', 49000), lane('FACT-2026-000044', 78500),
    lane('FACT-2026-000045', 5000), lane('FACT-2026-000046', 3500),
  ];
  const { adopted, merged } = reconcileDaySales(memory, laneRows);
  assert.equal(adopted.length, 2);
  assert.deepEqual(adopted.map(s => s.invoice_number).sort(), ['FACT-2026-000045', 'FACT-2026-000046']);
  assert.equal(merged.length, 4);
  // No duplicates on re-run (idempotent — live shop safe).
  const again = reconcileDaySales(merged, laneRows);
  assert.equal(again.adopted.length, 0);
});

test('ADR-054: CANCELLED lane rows adopt as visible journal rows, never dropped', () => {
  const { adopted } = reconcileDaySales([], [lane('FACT-2026-000041', 83500, 'CANCELLED')]);
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].status, 'CANCELLED');
});

test('ADR-054: fingerprint detects memory/lane divergence', () => {
  const memFp = dayFingerprint([mem('FACT-2026-000043')]);
  assert.equal(memFp.n, 1);
  const laneFp = { n: 4, ttcCt: 127500, first: 'FACT-2026-000043', last: 'FACT-2026-000046' };
  assert.notDeepEqual(memFp, laneFp);
});

test('v1.9.5: one exotic lane row never aborts the merge (skipped, counted, honest rows adopted)', () => {
  const exotic = lane('FACT-2026-000099', 99900);
  (exotic.items[0] as { unit: string }).unit = 'CARTON';
  const badPay = lane('FACT-2026-000098', 10000);
  badPay.sale.payment_method = 'VIREMENT';
  const { adopted, merged, skipped } = reconcileDaySales([], [
    lane('FACT-2026-000045', 5000), exotic, badPay,
  ]);
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].invoice_number, 'FACT-2026-000045');
  assert.equal(merged.length, 1);
  assert.equal(skipped, 2);
});

test('ADR-055: mergeLaneSalesInto unions lane+memory (missing adopted, known keep memory cost stamps)', () => {
  const memory = [mem('FACT-2026-000043'), mem('FACT-2026-000044')];
  const prov = mem('DRAFT-1');
  (prov as { is_provisional?: boolean }).is_provisional = true;
  delete (prov as { invoice_number?: string }).invoice_number;
  // Same invoice in lane with different centimes: memory wins on conflict
  // (it carries the unit_cost_ht stamp for CAMV); the lane only adds rows
  // memory lost (the pruned window) — exact centimes restored.
  const laneRows = [lane('FACT-2026-000044', 78500), lane('FACT-2026-000045', 5000)];
  const { merged, laneAdopted, skipped } = mergeLaneSalesInto([...memory, prov], laneRows);
  assert.equal(merged.length, 4, '2 known + 1 adopted + 1 provisional');
  assert.deepEqual(laneAdopted, ['FACT-2026-000045']);
  assert.equal(skipped, 0);
  const known = merged.find(s => s.invoice_number === 'FACT-2026-000044');
  assert.equal(known?.total_ttc, 500, 'known invoice keeps memory row');
  assert.ok(merged.some(s => s.is_provisional), 'provisional kept');
});

test('ADR-055: validateSalesRange guards bad/reversed/over-wide ranges', () => {
  assert.throws(() => validateSalesRange('nope', '2026-12-09'), /YYYY-MM-DD/);
  assert.throws(() => validateSalesRange('2026-12-09', '2026-12-08'), /reversed/);
  assert.throws(() => validateSalesRange('2020-01-01', '2026-12-09'), /span/);
  const ok = validateSalesRange('2026-12-01', '2026-12-09');
  assert.deepEqual(ok, { from: '2026-12-01', to: '2026-12-09' });
});
