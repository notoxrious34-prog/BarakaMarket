/**
 * ADR-054 — ledger reconciliation authority (single source of truth).
 *
 * SQLite is the sole system of record; UI memory is a read-through display
 * cache. This module is browser-safe (zero node imports) and pure except
 * the lane fetch edge:
 *
 * - `fetchLaneDayFull(day)` — native `sales_day_full` → loopback
 *   `GET /api/sales/day/:day/full` → null when both lanes are down.
 * - `laneRowToSale(row)` — exact centimes→DZD mapping (integers only).
 * - `reconcileDaySales(memory, lane)` — adopt lane-only rows by
 *   invoice_number (idempotent re-runs); upgrade memory provisionals whose
 *   id matches the lane `client_sale_id` (lost-upgrade edge); CANCELLED
 *   rows adopt as visible journal rows, never dropped.
 * - `dayFingerprint(sales)` — cheap {n, ttcCt, first, last} compare to
 *   decide whether a full fetch is needed at all.
 *
 * Accepted display loss (ADR-054): packMultiplier/packName and unit_cost_ht
 * are not lane-persisted; adopted rows default them (CAMV falls back to PMP).
 *
 * @module core/sales-ledger
 */
import { isTauriRuntime, LOOPBACK_BASE, getLoopbackToken } from './fiscal-authority.js';
import type { Sale, SaleItem, TVARate, PaymentMethod } from '../types/index.js';

/** Full lane row + items — the exact shape `sales_day_full` returns. */
export interface LaneSaleItem {
  product_id: number | null; barcode: string; name_fr: string; name_ar: string;
  unit_price_ct: number; qty_milli: number; unit: string; tva_rate: number;
  discount_bp: number; line_ht_ct: number; line_tva_ct: number; line_ttc_ct: number;
}

export interface LaneSaleFull {
  sale: {
    id: string; invoice_number: string; ticket_number: string;
    cashier_id: string; cashier_name: string;
    client_id: number | null; client_name: string | null;
    client_nif: string | null; client_nis: string | null; client_rc: string | null;
    client_ai: string | null; client_address: string | null;
    total_ht_ct: number; total_tva_ct: number; timbre_ct: number; total_ttc_ct: number;
    tva0_base_ct: number; tva0_amt_ct: number; tva0_ttc_ct: number;
    tva9_base_ct: number; tva9_amt_ct: number; tva9_ttc_ct: number;
    tva19_base_ct: number; tva19_amt_ct: number; tva19_ttc_ct: number;
    payment_method: string; tva_enabled: number; timbre_enabled: number;
    amount_paid_ct: number; amount_returned_ct: number; status: string;
    is_facture: number; created_at: string; client_sale_id: string | null;
  };
  items: LaneSaleItem[];
}

async function invokeNative<T>(command: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauriRuntime()) return null;
  try {
    const mod = await import('@tauri-apps/api/core');
    return ((await mod.invoke(command, args)) as T) ?? null;
  } catch {
    return null;
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const FETCH_TIMEOUT_MS = 20000;

/** Full lane rows for one fiscal day — native first, loopback fallback.
 * v1.9.5: a hung lane never stalls the boot — the fetch races a timeout and
 * resolves null so the UI marks lanes-down instead of freezing. */
export function fetchLaneDayFull(day: string): Promise<LaneSaleFull[] | null> {
  if (!DAY_RE.test(day)) throw new Error('[ledger] day must be YYYY-MM-DD');
  const run = (async (): Promise<LaneSaleFull[] | null> => {
    const native = await invokeNative<LaneSaleFull[]>('sales_day_full', { day });
    if (Array.isArray(native)) return native;
    try {
      const token = await getLoopbackToken();
      const r = await fetch(`${LOOPBACK_BASE}/api/sales/day/${day}/full`, {
        headers: token ? { 'x-baraka-loopback': token } : {},
      });
      if (!r.ok) return null;
      const rows = (await r.json()) as LaneSaleFull[];
      return Array.isArray(rows) ? rows : null;
    } catch {
      return null;
    }
  })();
  const timeout = new Promise<null>(resolve => {
    setTimeout(() => resolve(null), FETCH_TIMEOUT_MS);
  });
  return Promise.race([run, timeout]);
}

function asTvaRate(n: number): TVARate {
  if (n === 0 || n === 9 || n === 19) return n;
  throw new Error(`[ledger] bad tva_rate ${n}`);
}

function asUnit(u: string): SaleItem['unit'] {
  if (u === 'PIECE' || u === 'KG' || u === 'LITRE') return u;
  throw new Error(`[ledger] bad unit ${u}`);
}

function asPayment(m: string): PaymentMethod {
  if (m === 'ESPECES' || m === 'CIB' || m === 'DAHABIYA' || m === 'CREDIT') return m;
  throw new Error(`[ledger] bad payment_method ${m}`);
}

/** Exact lane→UI mapping. Centimes are integers — division is exact to 2dp. */
export function laneRowToSale(row: LaneSaleFull): Sale {
  const s = row.sale;
  const items: SaleItem[] = row.items.map(it => ({
    product_id: it.product_id ?? -1,
    barcode: it.barcode ?? '',
    name_fr: it.name_fr ?? '',
    name_ar: it.name_ar ?? '',
    unit_price_ttc: it.unit_price_ct / 100,
    quantity: it.qty_milli / 1000,
    unit: asUnit(it.unit),
    tva_rate: asTvaRate(it.tva_rate),
    discount_percent: (it.discount_bp ?? 0) / 100,
    total_line_ht: it.line_ht_ct / 100,
    total_line_tva: it.line_tva_ct / 100,
    total_line_ttc: it.line_ttc_ct / 100,
  }));
  const rate = (base: number, amt: number, ttc: number): { rate: TVARate; base_ht: number; tva_amount: number; total_ttc: number } => ({
    rate: 0 as TVARate, base_ht: base / 100, tva_amount: amt / 100, total_ttc: ttc / 100,
  });
  const b0 = rate(s.tva0_base_ct, s.tva0_amt_ct, s.tva0_ttc_ct); b0.rate = 0;
  const b9 = rate(s.tva9_base_ct, s.tva9_amt_ct, s.tva9_ttc_ct); b9.rate = 9;
  const b19 = rate(s.tva19_base_ct, s.tva19_amt_ct, s.tva19_ttc_ct); b19.rate = 19;
  if (s.status !== 'COMPLETED' && s.status !== 'CANCELLED') throw new Error(`[ledger] bad status ${s.status}`);
  return {
    id: s.id,
    invoice_number: s.invoice_number,
    ticket_number: s.ticket_number,
    cashier_id: s.cashier_id ?? '',
    cashier_name: s.cashier_name ?? '',
    client_id: s.client_id ?? undefined,
    client_name: s.client_name ?? undefined,
    client_nif: s.client_nif ?? undefined,
    client_nis: s.client_nis ?? undefined,
    client_rc: s.client_rc ?? undefined,
    client_ai: s.client_ai ?? undefined,
    client_address: s.client_address ?? undefined,
    items,
    total_ht: s.total_ht_ct / 100,
    tva_breakdown: { 0: b0, 9: b9, 19: b19 },
    total_tva: s.total_tva_ct / 100,
    timbre_fiscal: s.timbre_ct / 100,
    total_ttc: s.total_ttc_ct / 100,
    payment_method: asPayment(s.payment_method),
    amount_paid: s.amount_paid_ct / 100,
    amount_returned: s.amount_returned_ct / 100,
    status: s.status,
    created_at: s.created_at,
    is_facture_reglementaire: s.is_facture === 1,
    fiscal_regime: { tva_enabled: s.tva_enabled !== 0, timbre_enabled: s.timbre_enabled !== 0 },
    is_provisional: false,
  };
}

export interface DayFingerprint { n: number; ttcCt: number; first: string | null; last: string | null; }

/** Cheap divergence signal from UI memory (centimes to dodge float). */
export function dayFingerprint(sales: Sale[]): DayFingerprint {
  const inv = sales.map(s => s.invoice_number).sort();
  return {
    n: sales.length,
    ttcCt: sales.reduce((a, s) => a + Math.round(s.total_ttc * 100), 0),
    first: inv[0] ?? null,
    last: inv[inv.length - 1] ?? null,
  };
}

/**
 * Merge lane truth into memory. Returns adopted rows (for audit) + merged
 * array newest-first + skipped count. Idempotent: re-running adopts nothing.
 * v1.9.5: one exotic lane row (unknown unit/TVA/payment/status) is SKIPPED
 * and counted — it never aborts the merge, and the lane stays untouched
 * (the row heals on a later pass once mapped, never silently dropped).
 */
export function reconcileDaySales(memory: Sale[], lane: LaneSaleFull[]): { adopted: Sale[]; merged: Sale[]; skipped: number } {
  const byInvoice = new Map(memory.map(s => [s.invoice_number, s]));
  const byId = new Map(memory.map(s => [s.id, s]));
  const adopted: Sale[] = [];
  let skipped = 0;
  const upgraded = new Map<string, Sale>();
  for (const row of lane) {
    if (byInvoice.has(row.sale.invoice_number)) continue;
    let sale: Sale;
    try {
      sale = laneRowToSale(row);
    } catch {
      skipped += 1;
      continue;
    }
    const provisional = row.sale.client_sale_id ? byId.get(row.sale.client_sale_id) : undefined;
    if (provisional && provisional.is_provisional) {
      upgraded.set(provisional.id, sale); // lost-upgrade edge: same key, lane won
    } else if (!byId.has(row.sale.id)) {
      adopted.push(sale);
    }
  }
  const merged = memory.map(s => upgraded.get(s.id) ?? s).concat(adopted);
  merged.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id.localeCompare(a.id)));
  return { adopted, merged, skipped };
}

const RANGE_SPAN_MAX = 731;

/** ADR-055: range guards shared by the UI before any lane call (till guard). */
export function validateSalesRange(from: string, to: string): { from: string; to: string } {
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new Error('[ledger] range needs YYYY-MM-DD');
  if (from > to) throw new Error('[ledger] reversed range');
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
  if (!Number.isFinite(span) || span > RANGE_SPAN_MAX) throw new Error('[ledger] range span over 731 days');
  return { from, to };
}

const RANGE_FETCH_TIMEOUT_MS = 30000;

/** ADR-055: full lane rows over a fiscal-day range — native first, loopback
 * fallback, null when both lanes are down (Compta falls back to memory). */
export function fetchLaneRangeFull(from: string, to: string): Promise<LaneSaleFull[] | null> {
  validateSalesRange(from, to);
  const run = (async (): Promise<LaneSaleFull[] | null> => {
    const native = await invokeNative<LaneSaleFull[]>('sales_range_full', { from, to });
    if (Array.isArray(native)) return native;
    try {
      const token = await getLoopbackToken();
      const r = await fetch(`${LOOPBACK_BASE}/api/sales/range/${from}/${to}/full`, {
        headers: token ? { 'x-baraka-loopback': token } : {},
      });
      if (!r.ok) return null;
      const rows = (await r.json()) as LaneSaleFull[];
      return Array.isArray(rows) ? rows : null;
    } catch {
      return null;
    }
  })();
  const timeout = new Promise<null>(resolve => {
    setTimeout(() => resolve(null), RANGE_FETCH_TIMEOUT_MS);
  });
  return Promise.race([run, timeout]);
}

/**
 * ADR-055: union lane truth with memory for finance screens. The lane wins
 * by invoice_number (exact centimes); memory-only rows (today's unflushed,
 * provisionals) are kept; exotic lane rows are skipped and counted.
 * Idempotent: re-running adopts nothing new.
 */
export function mergeLaneSalesInto(memory: Sale[], lane: LaneSaleFull[]): { merged: Sale[]; laneAdopted: string[]; skipped: number } {
  const { adopted, merged, skipped } = reconcileDaySales(memory, lane);
  return { merged, laneAdopted: adopted.map(s => s.invoice_number), skipped };
}
