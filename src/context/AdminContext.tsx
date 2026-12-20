/**
 * Baraka Market — catalog/admin context (P0 context split, middle layer).
 * Owns the reference + movement master-data (products, barcodes, clients,
 * suppliers, purchases, settlements, payments, expenses, payroll, profile)
 * and its persistence. Changes here are low-frequency (user edits, imports),
 * so sale-flow subscribers never feel them. Consumes useSession for the
 * perm guard. Raw setters are exposed for the inner SaleContext's
 * cross-domain commits (stock drain, credit postings, drain upgrades).
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Advance,
  Client,
  DebtSettlement,
  Expense,
  ExpenseCategory,
  Product,
  ProductBarcodeAlias,
  PurchaseInvoice,
  PurchaseItem,
  SalarySettlement,
  StoreProfile,
  Supplier,
  SupplierPayment,
  Worker,
} from '../types';
import {
  initialClients,
  initialProducts,
  initialPurchases,
  initialStoreProfile,
  initialSuppliers,
} from '../data/seedData';
import { resilientSetItem } from '../core/safe-persist';
import { advancesForMonth, settleSalaryMath, applyAdvanceToBalance, applyPaydayToBalance } from '../core/payroll';
import { syncClientsMirror, upsertClientMirror } from '../core/client-authority';
import { upsertProductsNative } from '../core/product-authority';
import { auditSessionEvent } from '../core/session-authority.js';
import { restoreLocalSnapshotKeys } from '../core/local-snapshot.js';
import { reverseReceiptLines, editReceiptLines, applyReceiptLines } from '../core/purchase-lane';
import { nextBRNumber, validateReceptionPaymentCt, validateSupplierPaymentCt, supplierBalanceAfterCt, isValidNIF } from '../core/supplier-finance';
import { ean13CheckDigit } from '../core/barcode-svg';
import { validateCreditLimit } from '../core/client-debt';
import { dzdToCentimes, centimesToDzd } from '../core/money';
import { cashMoveNative, cashActiveNative } from '../core/fiscal-authority';
import type { TillOutcome } from '../core/till-outcome';
import { can } from '../core/rbac.js';
import { STORAGE_KEYS, demoSeedAllowed, lsStore } from './store-keys';
import { useSession } from './SessionContext';

export interface AdminContextType {
  products: Product[];
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>;
  productBarcodes: ProductBarcodeAlias[];
  addProductBarcode: (alias: ProductBarcodeAlias) => void;
  deleteProductBarcode: (barcode: string) => void;
  clients: Client[];
  setClients: React.Dispatch<React.SetStateAction<Client[]>>;
  suppliers: Supplier[];
  setSuppliers: React.Dispatch<React.SetStateAction<Supplier[]>>;
  purchases: PurchaseInvoice[];
  settlements: DebtSettlement[];
  setSettlements: React.Dispatch<React.SetStateAction<DebtSettlement[]>>;
  supplierPayments: SupplierPayment[];
  expenses: Expense[];
  workers: Worker[];
  advances: Advance[];
  salarySettlements: SalarySettlement[];
  storeProfile: StoreProfile;
  updateStoreProfile: (profile: Partial<StoreProfile>) => void;
  needsStoreSetup: boolean;
  completeStoreSetup: (profile: { store_name: string; rc_number: string; nif_number: string; nis_number?: string; ai_number?: string; address?: string; phone?: string }) => void;
  addSupplier: (supplier: Omit<Supplier, 'id' | 'balance_due'>) => Supplier;
  updateSupplier: (id: number, supplier: Partial<Supplier>) => void;
  deleteSupplier: (id: number) => void;
  recordPurchaseReception: (
    supplierId: number,
    items: PurchaseItem[],
    paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE' | 'CREDIT',
    amountPaid: number,
    note?: string
  ) => PurchaseInvoice;
  deletePurchaseReceipt: (id: string) => void;
  updatePurchaseReceipt: (
    id: string,
    patch: { items: PurchaseItem[]; note?: string; amountPaid: number; paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE' | 'CREDIT' }
  ) => void;
  settleSupplierDebt: (
    supplierId: number,
    amount: number,
    paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE',
    reference?: string,
    note?: string
  ) => Promise<SupplierPayment>;
  recordExpense: (input: {
    date: string; category: ExpenseCategory; amountDzd: number;
    method: 'ESPECES' | 'VIREMENT' | 'CHEQUE'; note?: string; workerId?: number;
  }) => Promise<Expense>;
  postTillExpense: (amountCt: number, reason: string) => Promise<TillOutcome>;
  addWorker: (worker: Omit<Worker, 'id' | 'balanceCt' | 'active' | 'createdAt'>) => Worker;
  updateWorker: (id: number, worker: Partial<Worker>) => void;
  deactivateWorker: (id: number) => void;
  recordAdvance: (input: { workerId: number; date: string; amountDzd: number; note?: string }) => Promise<{ advance: Advance; expense: Expense }>;
  settleSalary: (input: { workerId: number; month: string }) => Promise<SalarySettlement>;
  restoreReferenceScope: (
    snapshotJson: string,
    scopes: { products: boolean; suppliers: boolean; clients: boolean; workers: boolean },
  ) => Promise<string[]>;
  addProduct: (product: Omit<Product, 'id'>) => Product;
  upsertProductsBatch: (rows: Omit<Product, 'id'>[]) => { inserted: number; updated: number; skippedDup: number; affected: Product[] };
  updateProduct: (id: number, product: Partial<Product>) => void;
  deleteProduct: (id: number) => void;
  addClient: (client: Omit<Client, 'id' | 'credit_balance'>) => Client;
  updateClient: (id: number, client: Partial<Client>) => void;
  deleteClient: (id: number) => void;
}

const AdminContext = createContext<AdminContextType | null>(null);

// P2 (v1.4.4): shop expenses leave the till and justify the Z gap.
const EXPENSE_CATS: ExpenseCategory[] = ['LOYER', 'ELEC_EAU', 'TRANSPORT', 'MAINTENANCE', 'TELECOM', 'SALAIRES', 'AVANCES', 'AUTRE'];

export const AdminProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { sessionRef, requirePerm } = useSession();

  const [products, setProducts] = useState<Product[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.PRODUCTS);
      if (saved) return JSON.parse(saved);
      return !demoSeedAllowed() ? [] : initialProducts;
    } catch {
      return !demoSeedAllowed() ? [] : initialProducts;
    }
  });

  // ADR-004-MKT: browser-lane alias/pack registry (SQLite product_barcodes mirror).
  const [productBarcodes, setProductBarcodes] = useState<ProductBarcodeAlias[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.BARCODES);
      if (saved) return JSON.parse(saved) as ProductBarcodeAlias[];
    } catch { /* fall through to seed */ }
    // Demo colisage: EAU LALLA 1.5L (id 5, 45 DZD) — Pack x6 label at 250 DZD.
    // Skipped on a clean start (no demo product 5 exists there).
    if (!demoSeedAllowed()) return [];
    return [{ product_id: 5, barcode: '6130000001059', multiplier: 6, pack_name: 'Pack x6', price_override_ct: 25000 }];
  });
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEYS.BARCODES, JSON.stringify(productBarcodes)); } catch { /* private mode */ }
  }, [productBarcodes]);

  const addProductBarcode = useCallback((alias: ProductBarcodeAlias) => {
    const code = alias.barcode.trim();
    if (!code || !Number.isInteger(alias.multiplier) || alias.multiplier < 1) return;
    setProductBarcodes(prev => {
      const rest = prev.filter(a => a.barcode !== code);
      return [...rest, { ...alias, barcode: code }];
    });
  }, []);

  const deleteProductBarcode = useCallback((barcode: string) => {
    setProductBarcodes(prev => prev.filter(a => a.barcode !== barcode));
  }, []);

  const [clients, setClients] = useState<Client[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.CLIENTS);
      if (saved) return JSON.parse(saved);
      return !demoSeedAllowed() ? [] : initialClients;
    } catch {
      return !demoSeedAllowed() ? [] : initialClients;
    }
  });

  const [suppliers, setSuppliers] = useState<Supplier[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SUPPLIERS);
      if (saved) return JSON.parse(saved);
      return !demoSeedAllowed() ? [] : initialSuppliers;
    } catch {
      return !demoSeedAllowed() ? [] : initialSuppliers;
    }
  });

  const [purchases, setPurchases] = useState<PurchaseInvoice[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.PURCHASES);
      return saved ? JSON.parse(saved) : (!demoSeedAllowed() ? [] : initialPurchases);
    } catch {
      return !demoSeedAllowed() ? [] : initialPurchases;
    }
  });

  const [settlements, setSettlements] = useState<DebtSettlement[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SETTLEMENTS);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [supplierPayments, setSupplierPayments] = useState<SupplierPayment[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SUPPLIER_PAYMENTS);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [expenses, setExpenses] = useState<Expense[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.EXPENSES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [workers, setWorkers] = useState<Worker[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.WORKERS);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [advances, setAdvances] = useState<Advance[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.ADVANCES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [salarySettlements, setSalarySettlements] = useState<SalarySettlement[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SALARIES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [storeProfile, setStoreProfile] = useState<StoreProfile>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.STORE);
      const base = saved ? JSON.parse(saved) : initialStoreProfile;
      // Legacy profiles predate the regime toggles — absent means the tax applies.
      return {
        ...base,
        tva_enabled: base.tva_enabled !== false,
        timbre_enabled: base.timbre_enabled !== false,
      };
    } catch {
      return initialStoreProfile;
    }
  });

  // Persist storage — v1.9.6: every write is quota-safe (resilientSetItem
  // never throws). The shop till died black because ONE of these threw.
  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.PRODUCTS, JSON.stringify(products));
  }, [products]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.CLIENTS, JSON.stringify(clients));
  }, [clients]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.SUPPLIERS, JSON.stringify(suppliers));
  }, [suppliers]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.PURCHASES, JSON.stringify(purchases));
  }, [purchases]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.SETTLEMENTS, JSON.stringify(settlements));
  }, [settlements]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.SUPPLIER_PAYMENTS, JSON.stringify(supplierPayments));
  }, [supplierPayments]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.EXPENSES, JSON.stringify(expenses));
  }, [expenses]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.WORKERS, JSON.stringify(workers));
  }, [workers]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.ADVANCES, JSON.stringify(advances));
  }, [advances]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.SALARIES, JSON.stringify(salarySettlements));
  }, [salarySettlements]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.STORE, JSON.stringify(storeProfile));
  }, [storeProfile]);

  // Supplier & Goods Inbound Reception Actions
  const addSupplier = useCallback((supplierData: Omit<Supplier, 'id' | 'balance_due'>): Supplier => {
    // M7-fix: NIF is 15 digits when provided (the N1 audit note, now enforced).
    if (!isValidNIF(supplierData.nif ?? '')) throw new Error('[supplier] NIF must be exactly 15 digits');
    const newId = suppliers.length > 0 ? Math.max(...suppliers.map(s => s.id)) + 1 : 1;
    const newSupplier: Supplier = {
      ...supplierData,
      id: newId,
      balance_due: 0,
    };
    setSuppliers(prev => [newSupplier, ...prev]);
    return newSupplier;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suppliers]);

  const updateSupplier = useCallback((id: number, supplierData: Partial<Supplier>) => {
    if (supplierData.nif !== undefined && !isValidNIF(supplierData.nif ?? '')) {
      throw new Error('[supplier] NIF must be exactly 15 digits');
    }
    setSuppliers(prev => prev.map(s => (s.id === id ? { ...s, ...supplierData } : s)));
  }, []);

  const deleteSupplier = useCallback((id: number) => {
    setSuppliers(prev => prev.filter(s => s.id !== id));
  }, []);

  /**
   * CRITICAL FEATURE: Receiving goods from a supplier.
   * DIRECTLY updates stock & recalculates PMP (Prix Moyen Pondéré) for all products in the invoice!
   */
  const recordPurchaseReception = useCallback((
    supplierId: number,
    items: PurchaseItem[],
    paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE' | 'CREDIT',
    amountPaid: number,
    note?: string
  ): PurchaseInvoice => {
    const supplier = suppliers.find(s => s.id === supplierId);
    const supplierName = supplier ? supplier.name : `Fournisseur #${supplierId}`;

    // M-F2 (ADR-059): reception money runs in INTEGER CENTIMES end-to-end.
    // Line fields stay float DZD for display/storage compat, but every
    // total, guard and debt movement converts ONCE at this boundary —
    // no Math.round(x*100)/100 float sums anywhere in the supplier lane.
    let totalHtCt = 0;
    let totalTtcCt = 0;
    for (const item of items) {
      totalHtCt += dzdToCentimes(item.total_line_ht);
      totalTtcCt += dzdToCentimes(item.total_line_ttc);
    }
    const totalHT = centimesToDzd(totalHtCt);
    const totalTTC = centimesToDzd(totalTtcCt);

    // M4-fix + M-F2: overpayment refused in centimes (no 0.5ct tolerance).
    const paidAmountCt = dzdToCentimes(amountPaid);
    validateReceptionPaymentCt(totalTtcCt, paidAmountCt);
    const amountDueCt = totalTtcCt - paidAmountCt;
    const amountDue = centimesToDzd(amountDueCt);

    // M1-fix: persistent per-year counter seeded from existing BRs — never
    // purchases.length-based (deletes must not recycle fiscal numbers).
    const year = new Date().getFullYear();
    const invoiceNum = nextBRNumber(lsStore, year, purchases.map(p => p.invoice_number));

    const newInvoice: PurchaseInvoice = {
      id: `PURCHASE-${Date.now()}`,
      invoice_number: invoiceNum,
      supplier_id: supplierId,
      supplier_name: supplierName,
      items: [...items],
      total_ht: totalHT,
      total_tva: centimesToDzd(totalTtcCt - totalHtCt),
      total_ttc: totalTTC,
      payment_method: paymentMethod,
      amount_paid: amountPaid,
      amount_due: amountDue,
      date: new Date().toISOString(),
      note,
    };

    // 1. DIRECT STOCK & PMP RECALCULATION UPDATE IN PRODUCTS.
    // M5/M6-fix: new rows are precomputed (sequential ids, GS1 barcode) so the
    // native mirror can be synced mid-session with the exact same rows.
    const knownIds = new Set(products.map(p => p.id));
    let nextNewId = products.length > 0 ? Math.max(...products.map(p => p.id)) + 1 : 1;
    const created: Product[] = [];
    for (const item of items) {
      if (!knownIds.has(item.product_id)) {
        const base12 = `613${String(Math.floor(100000000 + Math.random() * 900000000))}`;
        created.push({
          id: nextNewId,
          barcode: item.barcode || (base12 + String(ean13CheckDigit(base12))),
          name_fr: item.name_fr,
          name_ar: item.name_ar || item.name_fr,
          category_id: 'epicerie',
          buy_price: item.unit_buy_price_ht,
          sell_price: item.unit_sell_price_ttc,
          tva_rate: item.tva_rate,
          stock_qty: item.quantity,
          min_stock_alert: 10,
          unit: item.unit,
          has_expiry_date: false,
        });
        knownIds.add(item.product_id);
        // Re-point the line at the real row id (unknown ids come from drafts).
        // `items` objects are shared with the invoice lines above (same refs),
        // so the stored voucher stays consistent with the created rows.
        item.product_id = nextNewId;
        nextNewId += 1;
      }
    }
    const afterApply = applyReceiptLines([...products, ...created], items).map(p => {
      const it = items.find(i => i.product_id === p.id);
      // Reception carries the selling price forward (same as before).
      return it && it.unit_sell_price_ttc ? { ...p, sell_price: it.unit_sell_price_ttc } : p;
    });
    setProducts(afterApply);
    // M5-fix: mirror the reception mid-session (native sale lane must see it).
    void upsertProductsNative([
      ...created,
      ...afterApply.filter(p => items.some(it => it.product_id === p.id) && !created.some(c => c.id === p.id)),
    ]);

    // 2. UPDATE SUPPLIER DEBT IF CREDIT OR PARTIAL PAYMENT
    // M-F2: exact centime movement — balance_due (float DZD field) is
    // converted once at the boundary, moved in integers, converted back.
    if (amountDueCt > 0) {
      setSuppliers(prev =>
        prev.map(s => {
          if (s.id === supplierId) {
            return {
              ...s,
              balance_due: centimesToDzd(supplierBalanceAfterCt(dzdToCentimes(s.balance_due), amountDueCt)),
            };
          }
          return s;
        })
      );
    }

    setPurchases(prev => [newInvoice, ...prev]);
    return newInvoice;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suppliers, products, purchases]);

  /**
   * Owner order 2026-11-03: full receipt edit/delete (manager+).
   * Delete reverses stock exactly (refuses when goods were sold since) and
   * backs out the PMP; the supplier debt is reduced by the receipt's unpaid
   * remainder, floored at zero. No physical invoice renumbering — the BR
   * sequence keeps its hole (fiscal trace).
   */
  const deletePurchaseReceipt = useCallback((id: string): void => {
    const s = sessionRef.current;
    if (!s || !can(s.role, 'products.edit')) throw new Error('[receipt] manager or owner required');
    const receipt = purchases.find(p => p.id === id);
    if (!receipt) throw new Error('[receipt] not found');
    const rev = reverseReceiptLines(products, receipt.items);
    if (!rev.products) throw new Error(`[receipt] ${rev.error}`);
    setProducts(prev => prev.map(p => {
      const next = rev.products!.find(x => x.id === p.id);
      return next ? { ...p, stock_qty: next.stock_qty, buy_price: next.buy_price } : p;
    }));
    // M5-fix: mirror the reversal mid-session (no stale native stock).
    void upsertProductsNative(rev.products!.filter(p => receipt.items.some(it => it.product_id === p.id)));
    setSuppliers(prev => prev.map(x => x.id === receipt.supplier_id
      ? { ...x, balance_due: centimesToDzd(supplierBalanceAfterCt(dzdToCentimes(x.balance_due), -dzdToCentimes(receipt.amount_due))) }
      : x));
    setPurchases(prev => prev.filter(p => p.id !== id));
    void auditSessionEvent(s.username, 'profile.change', `receipt ${receipt.invoice_number} deleted by ${s.username}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchases, products]);

  /** Edit = reverse old lines + apply new lines; invoice number kept. */
  const updatePurchaseReceipt = useCallback((
    id: string,
    patch: { items: PurchaseItem[]; note?: string; amountPaid: number; paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE' | 'CREDIT' },
  ): void => {
    const s = sessionRef.current;
    if (!s || !can(s.role, 'products.edit')) throw new Error('[receipt] manager or owner required');
    const receipt = purchases.find(p => p.id === id);
    if (!receipt) throw new Error('[receipt] not found');
    if (patch.items.length === 0) throw new Error('[receipt] a receipt needs at least one line');
    const out = editReceiptLines(products, receipt.items, patch.items);
    if (!out.products) throw new Error(`[receipt] ${out.error}`);
    // M-F2 (ADR-059): edited-receipt money in INTEGER CENTIMES, same as
    // reception — totals, guard and debt delta convert once at the boundary.
    let totalHtCt = 0;
    let totalTtcCt = 0;
    for (const item of patch.items) {
      totalHtCt += dzdToCentimes(item.total_line_ht);
      totalTtcCt += dzdToCentimes(item.total_line_ttc);
    }
    const totalHT = centimesToDzd(totalHtCt);
    const totalTTC = centimesToDzd(totalTtcCt);
    // M4-fix + M-F2: the edited receipt cannot be overpaid (centime-exact).
    const paidAmountCt = dzdToCentimes(patch.amountPaid);
    validateReceptionPaymentCt(totalTtcCt, paidAmountCt);
    const amountDueCt = totalTtcCt - paidAmountCt;
    const amountDue = centimesToDzd(amountDueCt);
    const changedIds = new Set([...receipt.items.map(i => i.product_id), ...patch.items.map(i => i.product_id)]);
    setProducts(prev => prev.map(p => {
      const next = out.products!.find(x => x.id === p.id);
      return next ? { ...p, stock_qty: next.stock_qty, buy_price: next.buy_price } : p;
    }));
    // M5-fix: mirror the edited rows mid-session.
    void upsertProductsNative(out.products!.filter(p => changedIds.has(p.id)));
    // Debt delta: remove the old unpaid remainder, add the new one.
    // M-F2: exact centime delta (new due - old due), floored at zero balance.
    const debtDeltaCt = amountDueCt - dzdToCentimes(receipt.amount_due);
    setSuppliers(prev => prev.map(x => x.id === receipt.supplier_id
      ? { ...x, balance_due: centimesToDzd(supplierBalanceAfterCt(dzdToCentimes(x.balance_due), debtDeltaCt)) }
      : x));
    setPurchases(prev => prev.map(p => p.id === id
      ? {
        ...p, items: [...patch.items], total_ht: totalHT,
        total_tva: centimesToDzd(totalTtcCt - totalHtCt), total_ttc: totalTTC,
        payment_method: patch.paymentMethod, amount_paid: patch.amountPaid,
        amount_due: amountDue, note: patch.note,
      }
      : p));
    void auditSessionEvent(s.username, 'profile.change', `receipt ${receipt.invoice_number} edited by ${s.username}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purchases, products]);

  const addSupplierSafe = addSupplier;

  /**
   * P3 (v1.4.4): scope-limited restore — reference master-data only
   * (products incl. barcodes, suppliers, client debts, workers). Movements,
   * seq counters, carts and drafts are NEVER restored: the fiscal chain and
   * numbering stay exactly as they are. Same fail-closed envelope as a full
   * restore (checksum + drift warnings).
   */
  const restoreReferenceScope = useCallback(async (
    snapshotJson: string,
    scopes: { products: boolean; suppliers: boolean; clients: boolean; workers: boolean },
  ): Promise<string[]> => {
    const s = sessionRef.current;
    if (!s || (s.role !== 'owner' && s.role !== 'manager')) throw new Error('[restore] manager required');
    const allow: string[] = [];
    if (scopes.products) allow.push(STORAGE_KEYS.PRODUCTS, STORAGE_KEYS.BARCODES);
    if (scopes.suppliers) allow.push(STORAGE_KEYS.SUPPLIERS);
    if (scopes.clients) allow.push(STORAGE_KEYS.CLIENTS);
    if (scopes.workers) allow.push(STORAGE_KEYS.WORKERS);
    if (allow.length === 0) throw new Error('[restore] select at least one reference scope');
    const res = await restoreLocalSnapshotKeys(snapshotJson, localStorage, allow);
    await auditSessionEvent(s.username, 'profile.change', `restore: reference scopes [${res.keys.join(', ')}] by ${s.username}`);
    return res.warnings.length > 0 ? [...res.keys, ...res.warnings.map(w => `warning: ${w}`)] : res.keys;
  }, [sessionRef]);

  const addProduct = useCallback((productData: Omit<Product, 'id'>): Product => {
    const newId = products.length > 0 ? Math.max(...products.map(p => p.id)) + 1 : 1;
    const newProd: Product = { ...productData, id: newId };
    setProducts(prev => [newProd, ...prev]);
    return newProd;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products]);

  /**
   * S1-fix (institutional stock audit): atomic batch UPSERT with sequential
   * ids in ONE functional update. The old per-row addProduct loop computed
   * every id from the same stale closure (duplicate ids, React key
   * collisions, wrong-row edits). In-batch barcode duplicates: last wins,
   * counted as skippedDup.
   */
  const upsertProductsBatch = useCallback((rows: Omit<Product, 'id'>[]): { inserted: number; updated: number; skippedDup: number; affected: Product[] } => {
    const seen = new Map<string, Omit<Product, 'id'>>();
    let skippedDup = 0;
    for (const r of rows) {
      if (seen.has(r.barcode)) skippedDup += 1;
      seen.set(r.barcode, r);
    }
    const uniq = [...seen.values()];
    const byBarcode = new Map(products.map(p => [p.barcode, p.id]));
    let nextId = products.length > 0 ? Math.max(...products.map(p => p.id)) + 1 : 1;
    const fresh: Product[] = [];
    const patches = new Map<number, Omit<Product, 'id'>>();
    let inserted = 0, updated = 0;
    for (const r of uniq) {
      const id = byBarcode.get(r.barcode);
      if (id !== undefined) { patches.set(id, r); updated += 1; }
      else { fresh.push({ ...r, id: nextId }); byBarcode.set(r.barcode, nextId); nextId += 1; inserted += 1; }
    }
    if (fresh.length > 0 || patches.size > 0) {
      setProducts(prev => {
        const patched = prev.map(p => { const u = patches.get(p.id); return u ? { ...p, ...u } : p; });
        return [...fresh, ...patched];
      });
    }
    const affected: Product[] = [...fresh];
    for (const [id, u] of patches.entries()) {
      const base = products.find(p => p.id === id);
      affected.push(base ? { ...base, ...u } : ({ ...u, id } as Product));
    }
    return { inserted, updated, skippedDup, affected };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products]);

  const updateProduct = useCallback((id: number, productData: Partial<Product>) => {
    setProducts(prev => prev.map(p => (p.id === id ? { ...p, ...productData } : p)));
  }, []);

  const deleteProduct = useCallback((id: number) => {
    setProducts(prev => prev.filter(p => p.id !== id));
  }, []);

  const addClient = useCallback((clientData: Omit<Client, 'id' | 'credit_balance'>): Client => {
    // D6/D7-fix: NIF optional but 15 digits when present; ceiling >= 0 (0 = unlimited).
    if (!isValidNIF(clientData.nif ?? '')) throw new Error('[client] NIF must be exactly 15 digits');
    validateCreditLimit(clientData.max_credit_limit);
    const newId = clients.length > 0 ? Math.max(...clients.map(c => c.id)) + 1 : 1;
    const newClient: Client = {
      ...clientData,
      id: newId,
      credit_balance: 0,
    };
    setClients(prev => [...prev, newClient]);
    // F4 (v1.8.4): the lane must know this identity before any CREDIT commit.
    void upsertClientMirror(newClient);
    return newClient;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients]);

  const updateClient = useCallback((id: number, clientData: Partial<Client>) => {
    if (clientData.nif !== undefined && !isValidNIF(clientData.nif ?? '')) {
      throw new Error('[client] NIF must be exactly 15 digits');
    }
    if (clientData.max_credit_limit !== undefined) validateCreditLimit(clientData.max_credit_limit);
    setClients(prev => {
      const next = prev.map(c => (c.id === id ? { ...c, ...clientData } : c));
      const updated = next.find(c => c.id === id);
      // F4: profile edits (incl. plafond) sync to the lane; balance never crosses.
      if (updated) void upsertClientMirror(updated);
      return next;
    });
  }, []);

  const deleteClient = useCallback((id: number) => {
    setClients(prev => prev.filter(c => c.id !== id));
  }, []);

  // v1.4.6 (#PROD-CASH): invoke-first till expense — the POS path was
  // fetch-only, so on user machines (no :3100) the till never saw till
  // expenses and the Z diff was wrong. Native lane owns the guards now.
  const postTillExpense = useCallback(async (amountCt: number, reason: string): Promise<TillOutcome> => {
    try {
      if (!Number.isInteger(amountCt) || amountCt <= 0) return 'lane-down';
      const active = await cashActiveNative();
      const sid = active?.session?.id;
      if (!sid) return 'no-session';
      const row = await cashMoveNative(sid, 'EXPENSE', amountCt, reason?.trim() || 'dépense');
      return row ? 'posted' : 'lane-down';
    } catch {
      return 'lane-down';
    }
  }, []);

  const recordExpense = useCallback(async (input: {
    date: string; category: ExpenseCategory; amountDzd: number;
    method: 'ESPECES' | 'VIREMENT' | 'CHEQUE'; note?: string; workerId?: number;
  }): Promise<Expense> => {
    const s = requirePerm('expense.record');
    if (!EXPENSE_CATS.includes(input.category)) throw new Error('[expense] bad category');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('[expense] bad date');
    if (!Number.isFinite(input.amountDzd) || input.amountDzd <= 0) throw new Error('[expense] bad amount');
    // Payroll categories flow ONLY through the advance/payday lanes (ledger integrity).
    if (input.category === 'AVANCES' || input.category === 'SALAIRES') {
      throw new Error('[expense] payroll categories require recordAdvance/settleSalary');
    }
    const amountCt = dzdToCentimes(input.amountDzd);
    const id = `EXP-${Date.now().toString(36).toUpperCase()}${expenses.length.toString(36).toUpperCase()}`;
    const tillOutcome: TillOutcome | 'method' = input.method === 'ESPECES'
      ? await postTillExpense(amountCt, `expense ${id} ${input.category}`)
      : 'method'; // VIREMENT/CHEQUE never touch the till: method-level hors-caisse.
    const tillPosted = tillOutcome === 'posted';
    const exp: Expense = {
      id, date: input.date, category: input.category, amountCt,
      method: input.method, note: input.note?.trim() || undefined,
      workerId: input.workerId, byUser: s.username, tillPosted,
      tillOutcome: tillOutcome === 'method' ? undefined : tillOutcome,
      createdAt: new Date().toISOString(),
    };
    setExpenses(prev => [...prev, exp]);
    await auditSessionEvent(s.username, 'expense.add',
      `expense ${id} ${input.category} ${amountCt}ct ${input.method} till:${tillOutcome === 'method' ? 'hors-caisse' : tillOutcome}`);
    return exp;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, postTillExpense, requirePerm]);

  const addWorker = useCallback((workerData: Omit<Worker, 'id' | 'balanceCt' | 'active' | 'createdAt'>): Worker => {
    requirePerm('worker.manage');
    if (!workerData.name.trim()) throw new Error('[worker] name required');
    if (!Number.isInteger(workerData.baseSalaryCt) || workerData.baseSalaryCt < 0) throw new Error('[worker] bad salary');
    const newId = workers.length > 0 ? Math.max(...workers.map(w => w.id)) + 1 : 1;
    const w: Worker = { ...workerData, name: workerData.name.trim(), id: newId, balanceCt: 0, active: true, createdAt: new Date().toISOString() };
    setWorkers(prev => [...prev, w]);
    return w;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, requirePerm]);

  const updateWorker = useCallback((id: number, patch: Partial<Worker>) => {
    requirePerm('worker.manage');
    setWorkers(prev => prev.map(w => (w.id === id ? { ...w, ...patch, id: w.id, balanceCt: w.balanceCt } : w)));
  }, [requirePerm]);

  const deactivateWorker = useCallback((id: number) => {
    requirePerm('worker.manage');
    setWorkers(prev => prev.map(w => (w.id === id ? { ...w, active: false } : w)));
  }, [requirePerm]);

  const recordAdvance = useCallback(async (input: { workerId: number; date: string; amountDzd: number; note?: string }): Promise<{ advance: Advance; expense: Expense }> => {
    const s = requirePerm('expense.record');
    const w = workers.find(x => x.id === input.workerId);
    if (!w || !w.active) throw new Error('[advance] unknown or inactive worker');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error('[advance] bad date');
    if (!Number.isFinite(input.amountDzd) || input.amountDzd <= 0) throw new Error('[advance] bad amount');
    const amountCt = dzdToCentimes(input.amountDzd);
    const advance: Advance = {
      id: `ADV-${Date.now().toString(36).toUpperCase()}${advances.length.toString(36).toUpperCase()}`,
      workerId: w.id, date: input.date, amountCt,
      note: input.note?.trim() || undefined, byUser: s.username, createdAt: new Date().toISOString(),
    };
    const tillOutcome = await postTillExpense(amountCt, `advance ${advance.id} worker ${w.name}`);
    const exp: Expense = {
      id: `EXP-${Date.now().toString(36).toUpperCase()}A${expenses.length.toString(36).toUpperCase()}`,
      date: input.date, category: 'AVANCES', amountCt, method: 'ESPECES',
      note: `سلفة: ${w.name}`, workerId: w.id, byUser: s.username,
      tillPosted: tillOutcome === 'posted', tillOutcome,
      createdAt: new Date().toISOString(),
    };
    setAdvances(prev => [...prev, advance]);
    setWorkers(prev => prev.map(x => (x.id === w.id ? { ...x, balanceCt: applyAdvanceToBalance(x.balanceCt, amountCt) } : x)));
    setExpenses(prev => [...prev, exp]);
    await auditSessionEvent(s.username, 'advance.add',
      `advance ${advance.id} worker ${w.name} ${amountCt}ct till:${tillOutcome}`);
    return { advance, expense: exp };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, advances, expenses, postTillExpense, requirePerm]);

  const settleSalary = useCallback(async (input: { workerId: number; month: string }): Promise<SalarySettlement> => {
    const s = requirePerm('payroll.settle');
    const w = workers.find(x => x.id === input.workerId);
    if (!w || !w.active) throw new Error('[salary] unknown or inactive worker');
    if (!/^\d{4}-\d{2}$/.test(input.month)) throw new Error('[salary] bad month');
    if (salarySettlements.some(x => x.workerId === w.id && x.month === input.month)) {
      throw new Error('[salary] month already settled (idempotent guard)');
    }
    const monthAdvancesCt = advancesForMonth(advances, w.id, input.month);
    const { netPaidCt, carryCt } = settleSalaryMath(w.baseSalaryCt, monthAdvancesCt);
    const tillOutcome: TillOutcome | 'zero' = netPaidCt > 0
      ? await postTillExpense(netPaidCt, `salary ${w.name} ${input.month}`)
      : 'zero'; // net 0: no till movement by construction.
    const rec: SalarySettlement = {
      id: `SAL-${input.month}-${w.id}`,
      workerId: w.id, month: input.month, baseSalaryCt: w.baseSalaryCt,
      advancesCt: monthAdvancesCt, netPaidCt, carryCt, byUser: s.username,
      createdAt: new Date().toISOString(),
    };
    if (netPaidCt > 0) {
      const exp: Expense = {
        id: `EXP-${Date.now().toString(36).toUpperCase()}S${expenses.length.toString(36).toUpperCase()}`,
        date: `${input.month}-28`, category: 'SALAIRES', amountCt: netPaidCt, method: 'ESPECES',
        note: `راتب ${input.month}: ${w.name}`, workerId: w.id, byUser: s.username,
        tillPosted: tillOutcome === 'posted',
        tillOutcome: tillOutcome === 'zero' ? undefined : tillOutcome,
        createdAt: new Date().toISOString(),
      };
      setExpenses(prev => [...prev, exp]);
    }
    setSalarySettlements(prev => [...prev, rec]);
    setWorkers(prev => prev.map(x => (x.id === w.id ? { ...x, balanceCt: applyPaydayToBalance(x.balanceCt, monthAdvancesCt) } : x)));
    await auditSessionEvent(s.username, 'salary.settle',
      `salary ${rec.id} worker ${w.name} base ${w.baseSalaryCt}ct advances ${monthAdvancesCt}ct net ${netPaidCt}ct carry ${carryCt}ct`);
    return rec;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers, advances, salarySettlements, expenses, postTillExpense, requirePerm]);

  /**
   * M2/M3/M4-fix (institutional audit): settling a supplier is a guarded,
   * audited money movement. Login + expense.record required; overpayment
   * refused; ESPECES posts a till EXPENSE movement (best-effort, same policy
   * as recordExpense — recorded as tillPosted/hors-caisse, never silent).
   */
  const settleSupplierDebt = useCallback(async (
    supplierId: number,
    amount: number,
    paymentMethod: 'ESPECES' | 'VIREMENT' | 'CHEQUE',
    reference?: string,
    note?: string
  ): Promise<SupplierPayment> => {
    const s = requirePerm('expense.record');
    const supplier = suppliers.find(x => x.id === supplierId);
    if (!supplier) throw new Error('[supplier-pay] supplier not found');
    // M4-fix + M-F2 (ADR-059): never pay more than the balance due —
    // guard, till posting and balance movement all in INTEGER CENTIMES.
    const balanceDueCt = dzdToCentimes(supplier.balance_due);
    const amountCt = dzdToCentimes(amount);
    validateSupplierPaymentCt(balanceDueCt, amountCt);
    const rounded = centimesToDzd(amountCt);
    // M2-fix: cash leaves the drawer through the till lane (or honestly not).
    // Non-cash methods never touch the till: 'n/a' in the audit trail.
    const tillOutcome: TillOutcome | 'n/a' = paymentMethod === 'ESPECES'
      ? await postTillExpense(amountCt, `supplier-pay ${supplier.name}`)
      : 'n/a';
    const supplierName = supplier.name;

    const payment: SupplierPayment = {
      id: `SUP-PAY-${Date.now()}`,
      supplier_id: supplierId,
      supplier_name: supplierName,
      amount: rounded,
      payment_method: paymentMethod,
      reference,
      date: new Date().toISOString(),
      note,
    };
    setSuppliers(prev =>
      prev.map(x => {
        if (x.id === supplierId) {
          const newBalance = centimesToDzd(supplierBalanceAfterCt(dzdToCentimes(x.balance_due), -amountCt));
          return { ...x, balance_due: newBalance };
        }
        return x;
      })
    );

    setSupplierPayments(prev => [payment, ...prev]);
    await auditSessionEvent(s.username, 'supplier.pay',
      `${supplierName} ${rounded} DZD ${paymentMethod} till:${tillOutcome}`);
    return payment;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suppliers, postTillExpense, requirePerm]);

  const updateStoreProfile = useCallback((profileData: Partial<StoreProfile>) => {
    setStoreProfile(prev => ({ ...prev, ...profileData }));
  }, []);

  // Gate-03 TASK 4: fresh installs (no setup flag) must provision identity first.
  const [needsStoreSetup, setNeedsStoreSetup] = useState<boolean>(() => {
    try {
      return localStorage.getItem('baraka_store_setup_done') !== '1';
    } catch {
      return false;
    }
  });
  const completeStoreSetup = useCallback((profile: { store_name: string; rc_number: string; nif_number: string; nis_number?: string; ai_number?: string; address?: string; phone?: string }) => {
    setStoreProfile(prev => ({ ...prev, ...profile }));
    try { localStorage.setItem('baraka_store_setup_done', '1'); } catch { /* private mode */ }
    setNeedsStoreSetup(false);
  }, []);

  const value = useMemo<AdminContextType>(() => ({
    products,
    setProducts,
    productBarcodes,
    addProductBarcode,
    deleteProductBarcode,
    clients,
    setClients,
    suppliers,
    setSuppliers,
    purchases,
    settlements,
    setSettlements,
    supplierPayments,
    expenses,
    workers,
    advances,
    salarySettlements,
    storeProfile,
    updateStoreProfile,
    needsStoreSetup,
    completeStoreSetup,
    addSupplier,
    updateSupplier,
    deleteSupplier,
    recordPurchaseReception,
    deletePurchaseReceipt,
    updatePurchaseReceipt,
    settleSupplierDebt,
    recordExpense,
    postTillExpense,
    addWorker,
    updateWorker,
    deactivateWorker,
    recordAdvance,
    settleSalary,
    restoreReferenceScope,
    addProduct,
    upsertProductsBatch,
    updateProduct,
    deleteProduct,
    addClient,
    updateClient,
    deleteClient,
  }), [
    products, productBarcodes, addProductBarcode, deleteProductBarcode,
    clients, suppliers, purchases, settlements, supplierPayments, expenses,
    workers, advances, salarySettlements, storeProfile, updateStoreProfile,
    needsStoreSetup, completeStoreSetup, addSupplier, updateSupplier,
    deleteSupplier, recordPurchaseReception, deletePurchaseReceipt,
    updatePurchaseReceipt, settleSupplierDebt, recordExpense, postTillExpense,
    addWorker, updateWorker, deactivateWorker, recordAdvance, settleSalary,
    restoreReferenceScope, addProduct, upsertProductsBatch, updateProduct,
    deleteProduct, addClient, updateClient, deleteClient,
  ]);

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
};

export function useAdmin(): AdminContextType {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error('useAdmin must be used within an <AdminProvider>');
  return ctx;
}
