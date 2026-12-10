/**
 * Baraka Market — shared context primitives (P0 context split).
 * Storage keys, the outbox StorageLike and the clean-start/demo-seed
 * helpers live here so Session/Admin/Sale contexts share one source
 * without importing each other. No React, no state — pure module.
 */
import type { StorageLike } from '../core/sale-outbox';
import { isTauriRuntime } from '../core/fiscal-authority';

export const STORAGE_KEYS = {
  PRODUCTS: 'baraka_products_v2',
  CLIENTS: 'baraka_clients_v2',
  SUPPLIERS: 'baraka_suppliers_v2',
  SALES: 'baraka_sales_v2',
  PURCHASES: 'baraka_purchases_v2',
  SETTLEMENTS: 'baraka_settlements_v2',
  SUPPLIER_PAYMENTS: 'baraka_supplier_payments_v2',
  EXPENSES: 'baraka_expenses_v2',
  WORKERS: 'baraka_workers_v2',
  ADVANCES: 'baraka_advances_v2',
  SALARIES: 'baraka_salary_settlements_v2',
  HELD_CARTS: 'baraka_held_carts_v2',
  STORE: 'baraka_store_v2',
  ACTIVE_DRAFT: 'baraka_active_draft_cart_v2',
  LANG: 'baraka_lang_v2',
  THEME: 'baraka_theme_v2',
  /** Owner «بداية نظيفة»: when set, initializers start empty instead of demo seed. */
  CLEAN_START: 'baraka_clean_start_v1',
  SEQ_FACT_PREFIX: 'baraka_seq_FACT_',
  SEQ_TICKET_PREFIX: 'baraka_seq_T_',
  SEQ_QUITTANCE_PREFIX: 'baraka_seq_Q_',
  BARCODES: 'baraka_product_barcodes_v1',
  /** Boot-audit: last running build, to audit silent updater installs. */
  LAST_SEEN_VERSION: 'baraka_last_seen_version_v1',
} as const;

/** localStorage-backed StorageLike for the sale outbox (never throws). */
export const lsStore: StorageLike = {
  getItem: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: queue stays in memory */ } },
};

export function isCleanStart(): boolean {
  try { return localStorage.getItem(STORAGE_KEYS.CLEAN_START) === '1'; } catch { return false; }
}

// PROD-SEED (v1.4.7): the installed exe starts EMPTY on a fresh profile —
// demo catalog/debts are a browser-dev convenience only. Saved shops are
// untouched (their rows come from localStorage, never from these seeds).
export function demoSeedAllowed(): boolean {
  try { return !isTauriRuntime() && !isCleanStart(); } catch { return false; }
}
