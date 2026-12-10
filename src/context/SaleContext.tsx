/**
 * Baraka Market — sale-flow context (P0 context split, inner layer).
 * Owns the live sale session: authority, sales ledger cache, selected
 * client, held carts, print modal, weight requests, outbox, ledger parity,
 * hardware scale, active view, license gate and every commit function.
 * Consumes useSession (guards) + useAdmin (catalog reads/writes) + useCart
 * (live lines). Catalog edits and session touches in other domains do not
 * re-render these subscribers — the value object is memoized and every
 * exposed function is useCallback-stable on its narrow slice.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccountingSummary,
  Client,
  DailyZReport,
  DebtSettlement,
  HeldCart,
  PaymentMethod,
  Product,
  Sale,
  SaleItem,
} from '../types';
import { initialClients } from '../data/seedData';
import { fiscalDayISO } from '../core/fiscal-day';
import { resilientSetItem, keepNewestSales } from '../core/safe-persist';
import { fetchLaneDayFull, reconcileDaySales, type LaneSaleFull } from '../core/sales-ledger.js';
import { calculateSaleTotals, effectivePackPriceCt } from '../core/cart-bridge';
import { parseScaleBarcodeCt as parseScaleBarcode, calculateTimbreFiscalCt, calculateSaleTotalsCt, calculateLineTotalsCt, effectiveTvaRate } from '../core/fiscal.centimes';
import {
  commitSale, commitSettlement, commitVoid,
  lastLaneError, isTauriRuntime,
  type AuthorityHeaderInput, type AuthorityItemInput,
} from '../core/fiscal-authority';
import { loginUser, auditSessionEvent } from '../core/session-authority.js';
import { can } from '../core/rbac.js';
import { mintSaleKey, enqueueOutbox, replayOutbox, loadOutbox, pendingOutboxCount, removeOutboxEntry, OUTBOX_KEY, type OutboxEntry } from '../core/sale-outbox';
import { parseQtyPrefix } from '../core/barcode-qty';
import { formatGrams } from '../core/display';
import { checkStockAvailability } from '../core/stock-guard';
import { fetchPinnedProducts, mergePinsInto } from '../core/pin-authority.js';
import { validateSettlementAmount, reverseCreditOnVoid } from '../core/client-debt';
import { printSaleAuto, showPoleTendered } from '../core/print-lane';
import { syncCatalogToNative } from '../core/product-authority';
import { upsertClientMirror, syncClientsMirror } from '../core/client-authority';
import { factoryResetNative, createSafetySnapshot } from '../core/fiscal-authority';
import { dzdToCentimes, centimesToDzd } from '../core/money';
import { calculateAccountingSummary } from '../utils/accounting';
import { useCart } from './CartContext';
import { STORAGE_KEYS, lsStore } from './store-keys';
import { useSession } from './SessionContext';
import { useAdmin } from './AdminContext';

export interface SaleContextType {
  sales: Sale[];
  selectedClient: Client;
  setSelectedClient: (client: Client) => void;
  heldCarts: HeldCart[];
  holdCurrentCart: (name?: string) => void;
  restoreHeldCart: (heldId: string) => void;
  deleteHeldCart: (heldId: string) => void;
  currentPrintSale: Sale | null;
  printModalType: 'ticket' | 'facture' | null;
  openPrintModal: (sale: Sale, type: 'ticket' | 'facture') => void;
  closePrintModal: () => void;
  lastSettlementQuittance: (DebtSettlement & { prev_balance: number; new_balance: number }) | null;
  closeSettlementQuittance: () => void;
  pendingWeight: { product: Product; mult: number } | null;
  setPendingWeight: (w: { product: Product; mult: number } | null) => void;
  triggerPinnedSlot: (slot: number, qty?: number) => { success: boolean; message: string };
  refreshPins: () => Promise<number>;
  scanBarcode: (barcode: string) => { success: boolean; message: string };
  clearCart: () => void;
  completeSale: (paymentMethod: PaymentMethod, amountPaid: number, isFactureReglementaire?: boolean) => Sale;
  completeSaleFiscal: (paymentMethod: PaymentMethod, amountPaid: number, isFactureReglementaire?: boolean) => Promise<Sale>;
  voidSale: (saleId: string, reason: string) => Promise<void>;
  settleClientDebt: (clientId: number, amount: number, paymentMethod: PaymentMethod, note?: string) => Promise<DebtSettlement>;
  ledgerParity: {
    todayMem: number; todayLane: number; healed: number;
    lastVerifyMs: number; lanesDown: boolean;
  } | null;
  verifyLedgerParity: (force?: boolean) => Promise<void>;
  outboxPending: number;
  outboxFailed: boolean;
  outboxEntries: OutboxEntry[];
  refreshOutbox: () => void;
  retryOutboxDrain: () => void;
  discardOutboxEntry: (key: string) => void;
  accountingSummary: AccountingSummary;
  generateDailyZReport: () => DailyZReport;
  factoryResetDemo: (ownerPin: string) => Promise<void>;
  factoryResetSafe: (ownerPin: string) => Promise<{ archive: string; cleared: Record<string, number> }>;
}

const SaleContext = createContext<SaleContextType | null>(null);

export const SaleProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { sessionRef, touchSession, auditFiscal, cashierStamp, language,
    authority, isFiscalMode, isHardwareScaleActive, scaleWeightGrams } = useSession();
  const { products, productBarcodes, clients, purchases, settlements, suppliers, supplierPayments, expenses,
    storeProfile, setProducts, setClients, setSettlements } = useAdmin();
  const cart = useCart();

  // Fiscal posture is shell-owned (SessionContext probe) — consumed read-only
  // here so the sale lane gates on the same verdict the badge renders.
  // Browser/localStorage lane is NEVER the fiscal authority (SQLite seq is).
  const authorityRef = useRef(authority);
  authorityRef.current = authority;

  const [sales, setSales] = useState<Sale[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.SALES);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  // ADR-054: live mirror of the cache for the lane reconciliation (the lane
  // owns the ledger; updaters must stay pure under StrictMode double-invoke).
  const salesRef = useRef<Sale[]>(sales);
  salesRef.current = sales;

  const [selectedClient, setSelectedClient] = useState<Client>(initialClients[0]);

  const [heldCarts, setHeldCarts] = useState<HeldCart[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.HELD_CARTS);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [currentPrintSale, setCurrentPrintSale] = useState<Sale | null>(null);
  const [printModalType, setPrintModalType] = useState<'ticket' | 'facture' | null>(null);
  const [lastSettlementQuittance, setLastSettlementQuittance] = useState<
    (DebtSettlement & { prev_balance: number; new_balance: number }) | null
  >(null);

  // ADR-053 P3: pinned-tiles weight request — POIDS via #N arms this;
  // PosView renders the weight strip and clears it on confirm/cancel.
  const [pendingWeight, setPendingWeight] = useState<{ product: Product; mult: number } | null>(null);

  // A1 (PLAN-v1.2.0): visible outbox depth for the footer badge.
  const [outboxPending, setOutboxPending] = useState<number>(() => pendingOutboxCount(lsStore));
  // A1 honesty: a finished drain that leaves entries behind is a failure,
  // not silence — the badge turns red until a drain fully clears the queue.
  const [outboxFailed, setOutboxFailed] = useState<boolean>(false);
  const [outboxEntries, setOutboxEntries] = useState<OutboxEntry[]>(() => loadOutbox(lsStore));

  /** A1: single refresh point — count + rows + failed flag stay consistent. */
  const refreshOutbox = useCallback((): void => {
    const q = loadOutbox(lsStore);
    setOutboxEntries(q);
    setOutboxPending(q.length);
    // failed is sticky: once a drain leaves residue, the badge stays red
    // until the queue is empty (retry success) or the owner discards.
    if (q.length === 0) setOutboxFailed(false);
  }, []);

  // ADR-054: the lane owns the ledger. Verify the display cache against
  // SQLite and adopt lane-only rows (idempotent). This heals a stale
  // localStorage and backfills the live shop after update — read-only on
  // the lane: no writes, no renumbering, no outbox interference.
  const [ledgerParity, setLedgerParity] = useState<{
    todayMem: number; todayLane: number; healed: number;
    lastVerifyMs: number; lanesDown: boolean;
  } | null>(null);
  const verifyInFlight = useRef(false);
  const lastVerifyRef = useRef(0);
  const verifyLedgerParity = useCallback(async (force = false): Promise<void> => {
    const now = Date.now();
    if (verifyInFlight.current) return;
    if (!force && now - lastVerifyRef.current < 60000) return;
    verifyInFlight.current = true;
    try {
      const today = fiscalDayISO(new Date(now));
      const days = [today, fiscalDayISO(new Date(now - 86400000))];
      const laneRows: LaneSaleFull[] = [];
      for (const d of days) {
        const rows = await fetchLaneDayFull(d).catch(() => null);
        if (rows) laneRows.push(...rows);
      }
      if (laneRows.length === 0 && salesRef.current.length > 0) {
        // Lanes down — mark stale, never fake-verified.
        setLedgerParity(p => (p ? { ...p, lanesDown: true, lastVerifyMs: now } : p));
        return;
      }
      const { adopted, merged, skipped } = reconcileDaySales(salesRef.current, laneRows);
      if (adopted.length > 0) {
        setSales(merged);
        auditFiscal('ledger.heal', `${adopted.length} rows adopted (${adopted[0].invoice_number}…${adopted[adopted.length - 1].invoice_number})${skipped > 0 ? ` · ${skipped} exotic skipped` : ''}`);
        for (const a of adopted) {
          auditFiscal('sale.adopt', `${a.invoice_number} · ${a.total_ttc} DZD (lane→cache backfill)`);
        }
      }
      const todayMem = merged.filter(s => !s.is_provisional && fiscalDayISO(new Date(s.created_at)) === today).length;
      const todayLane = laneRows.filter(r => fiscalDayISO(new Date(r.sale.created_at)) === today).length;
      setLedgerParity({ todayMem, todayLane, healed: adopted.length, lastVerifyMs: now, lanesDown: false });
      lastVerifyRef.current = now;
    } finally {
      verifyInFlight.current = false;
    }
  }, [auditFiscal]);

  // ADR-054: verify once at boot (heals before the cashier acts) + on
  // window focus (throttled 60s inside the verifier).
  useEffect(() => {
    void verifyLedgerParity(true);
    const onFocus = (): void => { void verifyLedgerParity(false); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [verifyLedgerParity]);

  // P0 (AR2): authority probe, version-shift audit, nav, scale hardware and
  // settings-tab state moved to SessionContext (outer) — consumed read-only
  // here via useSession so the shell never subscribes to the sale flow.

  // Sales cache: newest-first hot window. On quota the oldest half is pruned
  // and the write retried — the lane (SQLite) keeps the full ledger, so the
  // cache may shrink but the till never dies and today re-heals at boot.
  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.SALES, JSON.stringify(sales), {
      prune: (v: string) => {
        const arr = JSON.parse(v) as Sale[];
        return JSON.stringify(keepNewestSales(arr, Math.max(200, Math.floor(arr.length / 2))));
      },
    });
    // P0 (AR2): the outer SessionContext owns the license gate but not the
    // sales state — every commit notifies it to re-read the persisted cache.
    window.dispatchEvent(new Event('baraka:sales-changed'));
  }, [sales]);

  useEffect(() => {
    resilientSetItem(STORAGE_KEYS.HELD_CARTS, JSON.stringify(heldCarts));
  }, [heldCarts]);

  // P0 (AR2): license gate state moved to SessionContext (outer) — the trial
  // badge reads the persisted sales cache there; see baraka:sales-changed.

  /** ADR-053 P3: overlay DB pins onto the UI catalog (lanes → cache → disk). */
  const refreshPins = useCallback(async (): Promise<number> => {
    const pins = await fetchPinnedProducts();
    if (!pins) return -1; // both lanes down: tiles stay on the UI cache
    let n = 0;
    setProducts((prev) => {
      const merged = mergePinsInto(prev, pins);
      n = merged === prev ? 0 : pins.length;
      return merged;
    });
    return n;
  }, [setProducts]);

  // Catalog/client mirrors need the live rows without re-subscribing the
  // once-per-session sync effects — refs mirror the current render.
  const productsRef = useRef(products);
  productsRef.current = products;
  const clientsRef = useRef(clients);
  clientsRef.current = clients;

  /**
   * T4c (ADR-027): one-way catalog mirror, exe lane only, once per session.
   * Pushes the UI catalog into native SQLite so Rust sale commits decrement
   * MATCHED rows. Failure is silent by design — the sale lane NULLs unknown
   * FKs exactly as before, and the next session retries.
   */
  const nativeSyncRef = useRef(false);
  useEffect(() => {
    if (authority !== 'FISCAL_SQLITE' || nativeSyncRef.current || !isTauriRuntime()) return;
    nativeSyncRef.current = true;
    void syncCatalogToNative(productsRef.current).catch(() => { nativeSyncRef.current = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authority]);

  // F4 (v1.8.4): one-way client mirror, BOTH lanes, once per session.
  // Heals missing lane identities (screenshot case) so the next drain —
  // boot, 60s, or manual — commits instead of refusing.
  const clientsSyncRef = useRef(false);
  useEffect(() => {
    if (authority !== 'FISCAL_SQLITE' || clientsSyncRef.current) return;
    clientsSyncRef.current = true;
    void syncClientsMirror(clientsRef.current).catch(() => { clientsSyncRef.current = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authority]);

  // TASK-MKT-001: cart mutators live in CartContext (memoized, stable).
  // Thin wrappers keep internal call sites unchanged.
  const addToCart: (
    product: Product, quantity?: number, discountPercent?: number,
    pack?: { unitPriceTtc?: number; packMultiplier?: number; packName?: string; barcode?: string },
  ) => void = (product, quantity = 1, discountPercent = 0, pack) => {
    cart.addToCart(product, quantity, discountPercent, pack);
  };

  const updateCartItemQty = useCallback((index: number, quantity: number) => {
    cart.updateCartItemQty(index, quantity);
  }, [cart]);

  const updateCartItemDiscount = useCallback((index: number, discountPercent: number) => {
    cart.updateCartItemDiscount(index, discountPercent);
  }, [cart]);

  const removeFromCart = useCallback((index: number) => {
    cart.removeFromCart(index);
  }, [cart]);

  const clearCart = useCallback(() => {
    cart.clearCartLines();
    setSelectedClient(initialClients[0]);
  }, [cart]);

  const holdCurrentCart = useCallback((name?: string) => {
    if (cart.currentCart.length === 0) return;
    const newHeld: HeldCart = {
      id: `HOLD-${Date.now()}`,
      name: name || `Panier #${heldCarts.length + 1} - ${new Date().toLocaleTimeString()}`,
      items: [...cart.currentCart],
      client_id: selectedClient?.id,
      timestamp: new Date().toLocaleTimeString(),
    };
    setHeldCarts(prev => [newHeld, ...prev]);
    clearCart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, heldCarts.length, selectedClient, clearCart]);

  const restoreHeldCart = useCallback((heldId: string) => {
    const target = heldCarts.find(h => h.id === heldId);
    if (!target) return;
    cart.replaceCart(target.items);
    if (target.client_id) {
      const cl = clients.find(c => c.id === target.client_id);
      if (cl) setSelectedClient(cl);
    }
    setHeldCarts(prev => prev.filter(h => h.id !== heldId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, heldCarts, clients]);

  const deleteHeldCart = useCallback((heldId: string) => {
    setHeldCarts(prev => prev.filter(h => h.id !== heldId));
  }, []);

  // ADR-047 (APPROVED, replaces ADR-046 Tier 3): sales below available stock
  // are ALLOWED and flagged — the message is a warning, never a refusal.
  // Cumulative cart qty vs local stock, packs × multiplier, KG exact to milli.
  // The lanes re-verify authoritatively at commit and stamp was_negative.
  const stockShortMsg = useCallback((product: Product, addQty: number, packMult?: number | null): string | null => {
    const mult = packMult ?? 1;
    const line = cart.currentCart.find(i => i.product_id === product.id && (i.packMultiplier ?? 1) === mult);
    const shortage = checkStockAvailability(
      [{ product_id: product.id, name_fr: product.name_fr, quantity: (line?.quantity ?? 0) + addQty, packMultiplier: mult }],
      [{ id: product.id, stock_qty: product.stock_qty }],
    );
    if (!shortage) return null;
    const avail = product.unit === 'KG' ? formatGrams(shortage.available) : `${shortage.available} u`;
    // Scan feedback is French-only by convention (all scanBarcode messages).
    return `Vente à découvert: ${product.name_fr} (stock: ${avail})`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, products]);

  const scanBarcode = useCallback((rawInput: string): { success: boolean; message: string } => {
    const code = rawInput.trim();
    if (!code) return { success: false, message: 'Code vide' };

    // ADR-053 P3: pinned tiles — `#N` adds slot N, `Q*#N` adds Q× slot N.
    // Intercepted before every other parser (a slot ref is never a barcode).
    // PIECE/LIBRE join the cart directly; POIDS arms the weight strip
    // (pendingWeight) so the cashier picks net grams — never a blind 1 kg.
    const pinMatch = code.match(/^(?:(\d+)\s*\*\s*)?#(\d{1,2})$/);
    if (pinMatch) {
      const slot = parseInt(pinMatch[2], 10);
      const qty = pinMatch[1] ? parseInt(pinMatch[1], 10) : 1;
      if (slot >= 1 && slot <= 12 && qty >= 1 && qty <= 999) {
        // ADR-054: pin expiry compares against the fiscal day, never UTC.
        const today = fiscalDayISO(new Date());
        const pinned = products.find(
          (p) => p.pin_order === slot && (!p.pinned_until || p.pinned_until >= today),
        );
        if (pinned) {
          if (pinned.kind === 'POIDS') {
            setPendingWeight({ product: pinned, mult: qty });
            return { success: true, message: `Poids requis: ${pinned.name_fr} — choisissez les grammes` };
          }
          const shortP = stockShortMsg(pinned, qty);
          addToCart(pinned, qty);
          return { success: true, message: shortP ?? `Ajouté: ${pinned.name_fr} ×${qty}` };
        }
        return { success: false, message: `Emplacement #${slot} vide` };
      }
    }

    // B3: `N*CODE` — one scan carries the quantity (12 bottles, 3 keys).
    // Scale labels define their own qty, so the prefix only applies to
    // unit / pack / alias / fuzzy resolutions below.
    const { mult, core, hadPrefix } = parseQtyPrefix(code);

    // ADR-003-MKT: universal scale labels PP IIIII VVVVV C (20/21/22/28/29,
    // checksum-gated). Weight -> kg qty; price -> qty back-calculated so the
    // line total reproduces the label: qtyMilli = round(priceCt*10/sell_price).
    const scaleResult = parseScaleBarcode(core);
    if (scaleResult.isScale && scaleResult.itemCode) {
      const product = products.find(
        p => p.scale_item_code === scaleResult.itemCode
          || p.scale_item_code === String(scaleResult.rawNumericCode)
          || p.barcode === core
      );
      if (product) {
        if (scaleResult.mode === 'PRICE' && scaleResult.priceCt !== undefined) {
          const unitCt = Math.round(product.sell_price * 100);
          const qtyMilli = unitCt > 0 ? Math.round((scaleResult.priceCt * 1000) / unitCt) : 1000;
          const shortP = stockShortMsg(product, qtyMilli / 1000);
          addToCart(product, qtyMilli / 1000);
          return {
            success: true,
            message: `${product.name_fr} - ${(scaleResult.priceCt / 100).toFixed(2)} DZD (prix étiquette)` + (shortP ? ` — ${shortP}` : ''),
          };
        }
        const grams = scaleResult.weightGrams ?? 1000;
        const shortW = stockShortMsg(product, grams / 1000);
        addToCart(product, grams / 1000);
        return {
          success: true,
          message: `${product.name_fr} - ${grams} g pesé (balance)` + (shortW ? ` — ${shortW}` : ''),
        };
      }
    }

    const directProduct = products.find(p => p.barcode === core);
    if (directProduct) {
      // OWNER-2026-11-12: an explicitly typed prefix (`0,5*9305`) always
      // wins — the cashier weighed it in their head, not on the plateau.
      if (directProduct.is_scale_product && isHardwareScaleActive && !hadPrefix) {
        const weight = Math.round((scaleWeightGrams / 1000) * 1000) / 1000;
        const shortH = stockShortMsg(directProduct, weight);
        addToCart(directProduct, weight);
        return {
          success: true,
          message: `${directProduct.name_fr} (${Math.round(weight * 1000)} g) pesé` + (shortH ? ` — ${shortH}` : ''),
        };
      } else {
        const shortU = stockShortMsg(directProduct, mult);
        addToCart(directProduct, mult);
        return {
          success: true,
          message: (mult > 1 ? `${directProduct.name_fr} x${mult} ajouté` : `${directProduct.name_fr} ajouté`) + (shortU ? ` — ${shortU}` : ''),
        };
      }
    }

    // ADR-004-MKT priority 3: alternate barcode / multipack label registry.
    // Alias (x1) resolves transparently; pack (xN) resolves with multiplier +
    // effective price (override wins, else unit x N). Chime as usual.
    const alias = productBarcodes.find(a => a.barcode === core);
    if (alias) {
      const product = products.find(p => p.id === alias.product_id);
      if (product) {
        const multiplier = alias.multiplier;
        const effectiveCt = effectivePackPriceCt(
          Math.round(product.sell_price * 100), multiplier, alias.price_override_ct ?? null,
        );
        if (multiplier > 1) {
          const shortPk = stockShortMsg(product, mult, multiplier);
          addToCart(product, mult, 0, {
            unitPriceTtc: effectiveCt / 100,
            packMultiplier: multiplier,
            packName: alias.pack_name ?? `Pack x${multiplier}`,
            barcode: core,
          });
          return {
            success: true,
            message: `${product.name_fr} [${alias.pack_name ?? `Pack x${multiplier}`}]${mult > 1 ? ` x${mult}` : ''} - ${(effectiveCt / 100).toFixed(2)} DZD ajouté` + (shortPk ? ` — ${shortPk}` : ''),
          };
        }
        const shortA = stockShortMsg(product, mult);
        addToCart(product, mult, 0, { barcode: core });
        return { success: true, message: (mult > 1 ? `${product.name_fr} x${mult} ajouté` : `${product.name_fr} ajouté`) + (shortA ? ` — ${shortA}` : '') };
      }
    }

    const fuzzy = products.find(
      p =>
        p.barcode.includes(core) ||
        p.name_fr.toLowerCase().includes(core.toLowerCase()) ||
        p.name_ar.includes(core)
    );
    if (fuzzy) {
      const shortF = stockShortMsg(fuzzy, mult);
      addToCart(fuzzy, mult);
      return { success: true, message: (mult > 1 ? `${fuzzy.name_fr} x${mult} ajouté` : `${fuzzy.name_fr} ajouté`) + (shortF ? ` — ${shortF}` : '') };
    }

    return {
      success: false,
      message: `Produit introuvable pour le code: ${code}`,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, productBarcodes, isHardwareScaleActive, scaleWeightGrams, addToCart, stockShortMsg]);

  /** ADR-053 P3: Alt+1..9 + tile taps share the scan path (`#N` / `Q*#N`). */
  const triggerPinnedSlot = useCallback((slot: number, qty = 1): { success: boolean; message: string } => {
    if (!Number.isInteger(slot) || slot < 1 || slot > 12) return { success: false, message: 'Emplacement invalide' };
    return scanBarcode(qty > 1 ? `${qty}*#${slot}` : `#${slot}`);
  }, [scanBarcode]);

  const openPrintModal = useCallback((sale: Sale, type: 'ticket' | 'facture') => {
    setCurrentPrintSale(sale);
    setPrintModalType(type);
  }, []);

  const closePrintModal = useCallback(() => {
    setCurrentPrintSale(null);
    setPrintModalType(null);
  }, []);

  const closeSettlementQuittance = useCallback(() => {
    setLastSettlementQuittance(null);
  }, []);

  const completeSale = useCallback((
    paymentMethod: PaymentMethod,
    amountPaid: number,
    isFactureReglementaire = false
  ): Sale => {
    const totals = calculateSaleTotals(cart.currentCart, paymentMethod, storeProfile);
    const dateNow = new Date();
    // T2 (ADR-023): the browser NEVER mints fiscal numbers. Provisional rows
    // carry DRAFT refs (obviously non-fiscal, unique per finalize) until the
    // outbox drain upgrades them to authoritative FACT/T. NEVER sales.length.
    const draftRef = dateNow.getTime().toString(36).toUpperCase();
    const invoiceNumber = `DRAFT-FACT-${draftRef}`;
    const ticketNumber = `DRAFT-T-${draftRef}`;
    const returned = Math.max(0, Math.round(amountPaid - totals.total_ttc));

    const newSale: Sale = {
      id: `SALE-${Date.now()}`,
      invoice_number: invoiceNumber,
      ticket_number: ticketNumber,
      ...cashierStamp(),
      client_id: selectedClient.id,
      client_name: selectedClient.name,
      client_nif: selectedClient.nif,
      client_nis: selectedClient.nis,
      client_rc: selectedClient.rc,
      client_ai: selectedClient.ai,
      client_address: selectedClient.address,
      // C2-fix: stamp the cost actually borne, before any later PMP drift.
      items: cart.currentCart.map(it => ({
        ...it,
        unit_cost_ht: products.find(p => p.id === it.product_id)?.buy_price ?? it.unit_cost_ht,
      })),
      total_ht: totals.total_ht,
      tva_breakdown: totals.tva_breakdown,
      total_tva: totals.total_tva,
      timbre_fiscal: totals.timbre_fiscal,
      total_ttc: totals.total_ttc,
      payment_method: paymentMethod,
      amount_paid: amountPaid,
      amount_returned: returned,
      status: 'COMPLETED',
      created_at: dateNow.toISOString(),
      is_facture_reglementaire: isFactureReglementaire,
      is_provisional: true,
      fiscal_regime: {
        tva_enabled: storeProfile.tva_enabled !== false,
        timbre_enabled: storeProfile.timbre_enabled !== false,
      },
    };

    // Deduct stock quantities (ADR-004-MKT: packs drain multiplier x base units)
    setProducts(prev =>
      prev.map(p => {
        const itemSold = cart.currentCart.find(i => i.product_id === p.id);
        if (itemSold) {
          const baseUnits = itemSold.quantity * (itemSold.packMultiplier ?? 1);
          // ADR-047: arithmetic drain — the lane owns the truth, the local
          // mirror may go negative (flagged was_negative at commit).
          const newQty = Math.round((p.stock_qty - baseUnits) * 100) / 100;
          return { ...p, stock_qty: newQty };
        }
        return p;
      })
    );

    // If Credit payment, update client's carnet de dette balance
    if (paymentMethod === 'CREDIT' && selectedClient.id) {
      setClients(prev =>
        prev.map(c => {
          if (c.id === selectedClient.id) {
            return {
              ...c,
              credit_balance: Math.round((c.credit_balance + totals.total_ttc) * 100) / 100,
            };
          }
          return c;
        })
      );
    }

    setSales(prev => [newSale, ...prev]);
    clearCart();
    openPrintModal(newSale, isFactureReglementaire ? 'facture' : 'ticket');

    return newSale;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, products, selectedClient, storeProfile, cashierStamp, setProducts, setClients, clearCart, openPrintModal]);

  /**
   * T1 slice B (ADR-022): drain the offline outbox whenever the fiscal lane
   * is reachable. Successful replays UPGRADE the provisional browser rows
   * (same key → authoritative FACT/T), never duplicate them.
   */
  const drainOutbox = useCallback(async (): Promise<void> => {
    if (authorityRef.current !== 'FISCAL_SQLITE') return;
    try {
      const { done } = await replayOutbox(lsStore, async (e) => {
        const auth = e.kind === 'settlement'
          ? await commitSettlement(e.header as Parameters<typeof commitSettlement>[0])
          : await commitSale(e.header as AuthorityHeaderInput, e.items as AuthorityItemInput[]);
        // Surface the refusal reason on the stuck row — never fail silently.
        if (!auth) throw new Error(lastLaneError() ?? 'fiscal lane refused without reason');
        return auth;
      });
      if (done.length === 0) return;
      const saleDone = done.filter(d => d.kind === 'sale');
      if (saleDone.length > 0) {
        setSales(prev => prev.map(s => {
          const r = saleDone.find(d => d.provisionalId === s.id);
          return r && r.auth.invoice_number && r.auth.ticket_number
            ? { ...s, id: r.auth.id, invoice_number: r.auth.invoice_number, ticket_number: r.auth.ticket_number, is_provisional: false }
            : s;
        }));
        // T10: replayed commits are fiscal events too — one audit row each.
        for (const r of saleDone) {
          if (r.auth.invoice_number) auditFiscal('sale.commit', `${r.auth.invoice_number} (replay)`);
        }
        // ADR-054: drain changed the ledger — re-verify the cache.
        if (saleDone.length > 0) void verifyLedgerParity(true);
      }
      const settleDone = done.filter(d => d.kind === 'settlement');
      if (settleDone.length > 0) {
        setSettlements(prev => prev.map(s => {
          const r = settleDone.find(d => d.provisionalId === s.id);
          return r && r.auth.receipt_number
            ? { ...s, id: r.auth.id, receipt_number: r.auth.receipt_number }
            : s;
        }));
        for (const r of settleDone) {
          if (r.auth.receipt_number) auditFiscal('settlement.commit', `${r.auth.receipt_number} (replay)`);
        }
      }
    } catch { /* next drain will retry — the queue persists */ }
    finally {
      const q = loadOutbox(lsStore);
      setOutboxEntries(q);
      setOutboxPending(q.length);
      // A1 honesty: a finished drain that leaves residue is a FAILURE —
      // sticky red until the queue empties (retry success / owner discard).
      if (q.length > 0) setOutboxFailed(true);
      else setOutboxFailed(false);
    }
  }, [auditFiscal, verifyLedgerParity, setSettlements]);

  /** A1: manual retry from the footer badge (same lane gate as auto-drain). */
  const retryOutboxDrain = useCallback((): void => { void drainOutbox(); }, [drainOutbox]);

  /** A1: owner-only discard of a poison entry. Audited, never silent. */
  /**
   * F2 (v1.8.4): reverse the browser-only effects of a never-committed row.
   * Stock drain + credit debt (sales) or balance payment (settlements) minted
   * at creation are undone with the same rounding; the lane never saw the
   * row so nothing fiscal moves. The phantom row itself is dropped.
   */
  const reverseProvisionalEffects = useCallback((
    provisionalId: string,
    kind: 'sale' | 'settlement',
    settleHeader: { client_id?: number; amount_ct?: number } | null,
  ): void => {
    if (kind === 'sale') {
      const sale = sales.find(s => s.id === provisionalId);
      if (sale) {
        setProducts(prev => prev.map(p => {
          const it = sale.items.find(i => i.product_id === p.id);
          if (!it) return p;
          return { ...p, stock_qty: Math.round((p.stock_qty + it.quantity * (it.packMultiplier ?? 1)) * 100) / 100 };
        }));
        if (sale.payment_method === 'CREDIT' && sale.client_id) {
          const cid = sale.client_id;
          const tot = sale.total_ttc;
          setClients(prev => prev.map(c => (c.id === cid
            ? { ...c, credit_balance: reverseCreditOnVoid(c.credit_balance, tot) }
            : c)));
        }
        setSales(prev => prev.filter(s => s.id !== provisionalId));
      }
    } else if (settleHeader && settleHeader.client_id != null && (settleHeader.amount_ct ?? 0) > 0) {
      // A settlement reduces the displayed debt at creation; discarding the
      // uncommitted row must give it back (centimes -> DZD, same rounding).
      const cid = settleHeader.client_id;
      const back = Math.round((settleHeader.amount_ct as number)) / 100;
      setClients(prev => prev.map(c => (c.id === cid
        ? { ...c, credit_balance: Math.round((c.credit_balance + back) * 100) / 100 }
        : c)));
      setSettlements(prev => prev.filter(s => s.id !== provisionalId));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sales, setProducts, setClients, setSettlements]);

  const discardOutboxEntry = useCallback((key: string): void => {
    const target = loadOutbox(lsStore).find(e => e.key === key);
    if (!target) return;
    auditFiscal('sale.void', `outbox discard ${target.kind} ${target.provisionalId} (key ${key.slice(0, 8)}…) by ${sessionRef.current?.username ?? 'till'}`);
    // F2 (v1.8.4): the outbox row never reached the lane — the browser-only
    // effects minted at creation (stock drain, credit debt, settlement
    // payment) must be reversed, or phantom debt/stock survives the discard.
    reverseProvisionalEffects(target.provisionalId, target.kind,
      target.kind === 'settlement'
        ? (target.header as { client_id?: number; amount_ct?: number } | null)
        : null);
    removeOutboxEntry(lsStore, key);
    refreshOutbox();
  }, [auditFiscal, reverseProvisionalEffects, refreshOutbox, sessionRef]);

  // Drain whenever the authority settles on the fiscal lane (probe return,
  // loopback restart, first mount with the server already up).
  useEffect(() => {
    if (authority === 'FISCAL_SQLITE') void drainOutbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authority]);

  // v1.8.3: silent periodic re-drain — if the lane heals mid-session (admin
  // relaunch, catalog re-mirror), the backlog commits WITHOUT any click.
  // drainOutbox itself gates on the fiscal lane; the ref avoids stale closures.
  const drainRef = useRef(drainOutbox);
  drainRef.current = drainOutbox;
  useEffect(() => {
    if (outboxPending === 0) return undefined;
    const t = setInterval(() => { void drainRef.current(); }, 60000);
    return () => clearInterval(t);
  }, [outboxPending]);

  /**
   * Gate-02 TASK 1: authoritative checkout. Recomputes the cart through the
   * integer engine, POSTs to the SQLite loopback, and stamps the returned
   * monotonic FACT/T numbers. Falls back to provisional on any failure.
   */
  const completeSaleFiscal = useCallback(async (
    paymentMethod: PaymentMethod,
    amountPaid: number,
    isFactureReglementaire = false,
  ): Promise<Sale> => {
    // T8: no anonymous money. The UI gates behind the PIN screen; this guard
    // is the second wall (programmatic callers included).
    if (!sessionRef.current) throw new Error('[sale] login required');
    touchSession();
    if (cart.currentCart.length === 0) {
      return completeSale(paymentMethod, amountPaid, isFactureReglementaire);
    }
    // Minted once per finalize — the same key follows this sale through
    // POST, failure, outbox, and replay (T1 slice B, ADR-022).
    const saleKey = mintSaleKey();
    try {
      // Regime TVA off forces rate 0 at the source: lines, tiers, payload and
      // header stay mutually consistent (server re-verifies with the same flags).
      const regime = { tva_enabled: storeProfile.tva_enabled, timbre_enabled: storeProfile.timbre_enabled };
      const ctItems = cart.currentCart.map(it => {
        const eff = effectiveTvaRate(it.tva_rate, regime);
        const l = calculateLineTotalsCt(
          dzdToCentimes(it.unit_price_ttc), it.quantity, eff, it.discount_percent,
        );
        return {
          tva_rate: eff,
          total_line_ht_ct: l.total_line_ht_ct,
          total_line_tva_ct: l.total_line_tva_ct,
          total_line_ttc_ct: l.total_line_ttc_ct,
        };
      });
      const t = calculateSaleTotalsCt(ctItems, paymentMethod, {
        timbre_rate: storeProfile.timbre_rate,
        timbre_min: storeProfile.timbre_min,
        timbre_max: storeProfile.timbre_max,
        ...regime,
      });
      const createdAt = new Date().toISOString();
      const payloadItems = cart.currentCart.map((it, i) => ({
        product_id: it.product_id,
        barcode: it.barcode,
        name_fr: it.name_fr,
        name_ar: it.name_ar,
        unit_price_ct: dzdToCentimes(it.unit_price_ttc),
        // ADR-004-MKT: packs drain multiplier x base units (12 000 milli = 12 units).
        qty_milli: Math.round(it.quantity * (it.packMultiplier ?? 1) * 1000),
        unit: it.unit,
        tva_rate: ctItems[i].tva_rate,
        discount_bp: Math.round((it.discount_percent || 0) * 100),
        line_ht_ct: ctItems[i].total_line_ht_ct,
        line_tva_ct: ctItems[i].total_line_tva_ct,
        line_ttc_ct: ctItems[i].total_line_ttc_ct,
      }));
      const fiscalHeader: AuthorityHeaderInput = {
        client_sale_id: saleKey,
        ...cashierStamp(),
        client_id: selectedClient.id,
        client_name: selectedClient.name,
        payment_method: paymentMethod,
        fiscal_regime: {
          tva_enabled: storeProfile.tva_enabled !== false,
          timbre_enabled: storeProfile.timbre_enabled !== false,
        },
        amount_paid_ct: dzdToCentimes(amountPaid),
        amount_returned_ct: Math.max(0, dzdToCentimes(amountPaid) - t.total_ttc_ct),
        totals: {
          total_ht_ct: t.total_ht_ct,
          total_tva_ct: t.total_tva_ct,
          timbre_ct: t.timbre_ct,
          total_ttc_ct: t.total_ttc_ct,
          tva_breakdown: {
            0: { base_ht_ct: t.tva_breakdown[0].base_ht_ct, tva_amount_ct: t.tva_breakdown[0].tva_amount_ct, total_ttc_ct: t.tva_breakdown[0].total_ttc_ct },
            9: { base_ht_ct: t.tva_breakdown[9].base_ht_ct, tva_amount_ct: t.tva_breakdown[9].tva_amount_ct, total_ttc_ct: t.tva_breakdown[9].total_ttc_ct },
            19: { base_ht_ct: t.tva_breakdown[19].base_ht_ct, tva_amount_ct: t.tva_breakdown[19].tva_amount_ct, total_ttc_ct: t.tva_breakdown[19].total_ttc_ct },
          },
        },
        is_facture: isFactureReglementaire ? 1 : 0,
        created_at: createdAt,
      };
      // ADR-047: no local stock block — the lane decides authoritatively at
      // commit and stamps was_negative (scan already warned the cashier).
      // F4 (v1.8.4): ensure the lane knows this client BEFORE a CREDIT
      // commit — awaited (single row, both lanes). Failure is silent here;
      // the commit refuses loudly with the reason (screenshot case).
      // F1 (v1.8.4): advisory plafond pre-check — the lane enforces at
      // commit (fraction rounding may differ by 0.01; lane is final).
      if (paymentMethod === 'CREDIT') {
        await upsertClientMirror(selectedClient).catch(() => false);
        const projected = selectedClient.credit_balance + t.total_ttc_ct / 100;
        if (selectedClient.max_credit_limit > 0 && projected - selectedClient.max_credit_limit > 0.005) {
          throw new Error(
            `[sale] plafond dépassé — solde ${selectedClient.credit_balance} + vente ${(t.total_ttc_ct / 100).toFixed(2)} > plafond ${selectedClient.max_credit_limit}`,
          );
        }
      }
      // Degraded lane: no commit when the fiscal lane is unreachable (rush hour first).
      const out = authorityRef.current === 'FISCAL_SQLITE'
        ? await commitSale(fiscalHeader, payloadItems)
        : null;
      if (!out) {
        // Provisional now, fiscal later: the SAME key + payload wait in the
        // outbox; the drain upgrades this row instead of duplicating it.
        const provisional = completeSale(paymentMethod, amountPaid, isFactureReglementaire);
        enqueueOutbox(lsStore, {
          key: saleKey, kind: 'sale', provisionalId: provisional.id,
          header: fiscalHeader, items: payloadItems,
          enqueuedAt: createdAt, attempts: 0,
          lastError: lastLaneError() ?? undefined,
        });
        refreshOutbox(); // A1: badge + rows now
        return provisional;
      }
      const totals = calculateSaleTotals(cart.currentCart, paymentMethod, storeProfile);
      const authoritative: Sale = {
        id: out.id,
        invoice_number: out.invoice_number,
        ticket_number: out.ticket_number,
        ...cashierStamp(),
        client_id: selectedClient.id,
        client_name: selectedClient.name,
        // C2-fix: stamp the cost actually borne, before any later PMP drift.
        items: cart.currentCart.map(it => ({
          ...it,
          unit_cost_ht: products.find(p => p.id === it.product_id)?.buy_price ?? it.unit_cost_ht,
        })),
        total_ht: totals.total_ht,
        tva_breakdown: totals.tva_breakdown,
        total_tva: totals.total_tva,
        timbre_fiscal: totals.timbre_fiscal,
        total_ttc: totals.total_ttc,
        payment_method: paymentMethod,
        amount_paid: amountPaid,
        amount_returned: Math.max(0, Math.round(amountPaid - totals.total_ttc)),
        status: 'COMPLETED',
        created_at: createdAt,
        is_facture_reglementaire: isFactureReglementaire,
        is_provisional: false,
        fiscal_regime: {
          tva_enabled: storeProfile.tva_enabled !== false,
          timbre_enabled: storeProfile.timbre_enabled !== false,
        },
      };
      setProducts(prev =>
        prev.map(p => {
          const itemSold = cart.currentCart.find(i => i.product_id === p.id);
          if (itemSold) {
            // ADR-047: arithmetic drain (may go negative — see above).
            const newQty = Math.round((p.stock_qty - itemSold.quantity) * 100) / 100;
            return { ...p, stock_qty: newQty };
          }
          return p;
        }),
      );
      if (paymentMethod === 'CREDIT' && selectedClient.id) {
        setClients(prev =>
          prev.map(c => (c.id === selectedClient.id
            ? { ...c, credit_balance: Math.round((c.credit_balance + totals.total_ttc) * 100) / 100 }
            : c)),
        );
      }
      setSales(prev => [authoritative, ...prev]);
      // T10: authoritative money leaves an audit row (actor + FACT number).
      auditFiscal('sale.commit', `${authoritative.invoice_number} · ${authoritative.total_ttc} DZD`);
      // ADR-054: the ledger changed — re-verify the cache (adopts any row
      // this commit path did not stamp, e.g. a lost upgrade).
      void verifyLedgerParity(true);
      // T5 (ADR-028): Lane A auto-spool (ticket + drawer on cash) and pole
      // tendered frame — fire-and-forget; Lane B (CSS modal print) is
      // unaffected and stays the instant path.
      void printSaleAuto(authoritative, storeProfile, language === 'ar');
      void showPoleTendered(amountPaid, Math.max(0, Math.round(amountPaid - totals.total_ttc)), paymentMethod);
      // A successful commit proves the lane is alive — flush any backlog now.
      void drainOutbox();
      clearCart();
      openPrintModal(authoritative, isFactureReglementaire ? 'facture' : 'ticket');
      return authoritative;
    } catch (e) {
      // F1 (v1.8.4): a deterministic plafond refusal must surface loudly —
      // never degrade into an untracked provisional (no outbox, no reason).
      if (e instanceof Error && /plafond dépassé/.test(e.message)) throw e;
      return completeSale(paymentMethod, amountPaid, isFactureReglementaire);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, products, selectedClient, storeProfile, cashierStamp, touchSession, completeSale, setProducts, setClients, auditFiscal, verifyLedgerParity, drainOutbox, clearCart, openPrintModal, refreshOutbox, sessionRef, language]);

  /**
   * #003 (Phase A): authoritative void — manager+ only, reason mandatory.
   * Native invoke first, loopback fallback; throws when neither lane answers
   * (the row keeps COMPLETED rather than faking a void).
   */
  const voidSale = useCallback(async (saleId: string, reason: string): Promise<void> => {
    const s = sessionRef.current;
    if (!s) throw new Error('[void] login required');
    if (!can(s.role, 'sale.void')) throw new Error('[void] manager or owner required');
    const why = reason.trim();
    if (!why) throw new Error('[void] reason is mandatory (legal journal)');
    touchSession();
    const target = sales.find(x => x.id === saleId);
    if (!target) throw new Error('[void] sale not found');
    if (target.status !== 'COMPLETED') throw new Error('[void] only COMPLETED sales can be voided');
    let out: { id: string; status: string } | null = null;
    try {
      out = await commitVoid(saleId, why, s.username);
    } catch (e) {
      // F2 (v1.8.4): the lane never saw this provisional ("sale not found") —
      // cancel browser-only: reverse creation effects, drop the phantom row
      // and its outbox entries. Any other error still throws (lane truth).
      if (!target.is_provisional || !/not found/i.test((e as Error).message)) throw e;
      reverseProvisionalEffects(target.id, 'sale', null);
      for (const q of loadOutbox(lsStore).filter(q => q.provisionalId === target.id)) {
        removeOutboxEntry(lsStore, q.key);
      }
      refreshOutbox();
      auditFiscal('sale.void', `${target.invoice_number} (provisional cancel — lane never saw it) by ${s.username}`);
      return;
    }
    if (!out) throw new Error('[void] fiscal lane unreachable — retry when MODE FISCAL ACTIF');
    setSales(prev => prev.map(x => (x.id === saleId ? { ...x, status: 'CANCELLED' as const } : x)));
    // D3-fix: voiding a CREDIT sale gives the debt back — the carnet must not
    // keep charging a legally cancelled sale (same rounding as the increment).
    if (target.payment_method === 'CREDIT' && target.client_id) {
      const voidedClientId = target.client_id;
      const voidedTotal = target.total_ttc;
      setClients(prev =>
        prev.map(c => (c.id === voidedClientId
          ? { ...c, credit_balance: reverseCreditOnVoid(c.credit_balance, voidedTotal) }
          : c)),
      );
    }
    auditFiscal('sale.void', `${target.invoice_number} (${why}) by ${s.username}`);
    // ADR-054: the ledger changed — re-verify the cache.
    void verifyLedgerParity(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sales, touchSession, reverseProvisionalEffects, refreshOutbox, auditFiscal, verifyLedgerParity, setClients, sessionRef]);

  const settleClientDebt = useCallback(async (
    clientId: number,
    amount: number,
    paymentMethod: PaymentMethod,
    note?: string
  ): Promise<DebtSettlement> => {
    if (!sessionRef.current) throw new Error('[settle] login required');
    touchSession();
    // D1-fix: no ghost settlements, no overpayment, no zero/negative amounts.
    // The UI caps max={balance}, but the context is the last line of defence.
    const client = clients.find(c => c.id === clientId);
    if (!client) throw new Error('[settle] client not found');
    validateSettlementAmount(amount, client.credit_balance);
    const clientName = client.name;
    const prevBalance = client.credit_balance;

    // INVARIANT 3 (Art. 136): ESPECES settlements >= 50 DZD carry timbre.
    // Principal reduces the debt; timbre is collected ON TOP for the Treasury.
    const amountCt = dzdToCentimes(amount);
    const timbreCt = calculateTimbreFiscalCt(amountCt, paymentMethod, {
      timbre_rate: storeProfile.timbre_rate,
      timbre_min: storeProfile.timbre_min,
      timbre_max: storeProfile.timbre_max,
      timbre_enabled: storeProfile.timbre_enabled,
    });
    const timbre = centimesToDzd(timbreCt);
    const totalCollected = Math.round((amount + timbre) * 100) / 100;
    const nowIso = new Date().toISOString();
    // T2b (ADR-024): one key per settlement — same key through POST, failure,
    // outbox, and replay. The server Q seq is the sole source of Q numbers.
    const settleKey = mintSaleKey();
    const fiscalInput = {
      client_id: clientId, client_name: clientName, amount_ct: amountCt,
      payment_method: paymentMethod, timbre_ct: timbreCt,
      total_collected_ct: amountCt + timbreCt,
      timbre_enabled: storeProfile.timbre_enabled !== false,
      client_settlement_key: settleKey, date: nowIso, note: note ?? null,
    };
    const out = authorityRef.current === 'FISCAL_SQLITE'
      ? await commitSettlement(fiscalInput)
      : null;
    const receipt_number = out?.receipt_number
      ?? `DRAFT-Q-${Date.now().toString(36).toUpperCase()}`;

    const settlement: DebtSettlement = {
      id: out?.id ?? `SETTLE-${Date.now()}`,
      client_id: clientId,
      client_name: clientName,
      amount: Math.round(amount * 100) / 100,
      payment_method: paymentMethod,
      date: nowIso,
      note,
      timbre_fiscal: timbre,
      total_collected: totalCollected,
      receipt_number,
      timbre_enabled: storeProfile.timbre_enabled !== false,
    };

    setClients(prev =>
      prev.map(c => {
        if (c.id === clientId) {
          const newBalance = Math.max(0, Math.round((c.credit_balance - amount) * 100) / 100);
          return { ...c, credit_balance: newBalance };
        }
        return c;
      })
    );

    setSettlements(prev => [settlement, ...prev]);
    const newBalance = Math.max(0, Math.round((prevBalance - amount) * 100) / 100);
    setLastSettlementQuittance({ ...settlement, prev_balance: prevBalance, new_balance: newBalance });
    if (!out) {
      // Provisional now, fiscal later — same T1 pattern as sales.
      enqueueOutbox(lsStore, {
        key: settleKey, kind: 'settlement', provisionalId: settlement.id,
        header: fiscalInput, items: [], enqueuedAt: nowIso, attempts: 0,
      });
      refreshOutbox(); // A1: badge + rows now
    } else {
      // T10: authoritative debt collection leaves an audit row.
      auditFiscal('settlement.commit', `${settlement.receipt_number} · ${settlement.total_collected} DZD`);
      void drainOutbox();
    }
    return settlement;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, storeProfile, touchSession, setClients, setSettlements, auditFiscal, drainOutbox, refreshOutbox, sessionRef]);

  /**
   * P3 (v1.4.4): the local half of any clean-start — wipes operational
   * localStorage (catalog, movements, seq counters, carts, drafts, P2
   * expenses/workers) and arms CLEAN_START so initializers reseed empty.
   * Identity (users/SQLite, store profile, license, language) is untouched.
   */
  const wipeLocalOperational = useCallback((): void => {
    const wipeExact = [
      STORAGE_KEYS.PRODUCTS, STORAGE_KEYS.CLIENTS, STORAGE_KEYS.SUPPLIERS,
      STORAGE_KEYS.SALES, STORAGE_KEYS.PURCHASES, STORAGE_KEYS.SETTLEMENTS,
      STORAGE_KEYS.SUPPLIER_PAYMENTS, STORAGE_KEYS.EXPENSES, STORAGE_KEYS.WORKERS,
      STORAGE_KEYS.ADVANCES, STORAGE_KEYS.SALARIES, STORAGE_KEYS.HELD_CARTS,
      STORAGE_KEYS.ACTIVE_DRAFT, STORAGE_KEYS.BARCODES, OUTBOX_KEY,
    ];
    for (const k of wipeExact) {
      try { localStorage.removeItem(k); } catch { /* private mode */ }
    }
    // Seq counters (FACT/T/Q/BL…) restart from zero on a clean shop.
    try {
      const seqKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('baraka_seq_'))) seqKeys.push(k);
      }
      for (const k of seqKeys) localStorage.removeItem(k);
      // Marker: initializers start empty instead of reseeding demo data.
      resilientSetItem(STORAGE_KEYS.CLEAN_START, '1');
    } catch { /* private mode */ }
  }, []);

  /**
   * Owner order 2026-11-03: «بداية نظيفة» — wipe all demo/operational data
   * (products, clients, suppliers, sales, purchases, settlements, payments,
   * held carts, drafts, outbox residue, seq counters, barcode aliases) and
   * keep identity: users (SQLite), store profile, license, language/theme,
   * session. Owner PIN required; refused while the outbox has residue.
   */
  const factoryResetDemo = useCallback(async (ownerPin: string): Promise<void> => {
    const s = sessionRef.current;
    if (!s || s.role !== 'owner') throw new Error('[reset] owner required');
    const v = await loginUser(s.username, ownerPin);
    if (!v.ok) throw new Error('[reset] PIN incorrect');
    if (pendingOutboxCount(lsStore) > 0) {
      throw new Error('[reset] outbox has pending operations — drain first');
    }
    wipeLocalOperational();
    await auditSessionEvent(s.username, 'profile.change', 'danger: factory clean-start by owner (demo data wiped, identity kept)');
    window.location.reload();
  }, [wipeLocalOperational, sessionRef]);

  /**
   * P3 (v1.4.4): guarded clean-start. Step 1 (mandatory): take a fresh
   * retention-exempt safety snapshot. Step 2: audited native wipe — refuses
   * without the snapshot's proof, clears the trial books, restarts numbering
   * at 000001 with a genesis audit row. Step 3: local operational wipe.
   * Nothing is touched until the snapshot lands; the native lane refuses
   * unless the archive verifies, so a half-reset cannot strand the shop.
   */
  const factoryResetSafe = useCallback(async (ownerPin: string): Promise<{ archive: string; cleared: Record<string, number> }> => {
    const s = sessionRef.current;
    if (!s || s.role !== 'owner') throw new Error('[reset] owner required');
    const v = await loginUser(s.username, ownerPin);
    if (!v.ok) throw new Error('[reset] PIN incorrect');
    if (pendingOutboxCount(lsStore) > 0) {
      throw new Error('[reset] outbox has pending operations — drain first');
    }
    const snap = await createSafetySnapshot();
    const reset = await factoryResetNative(snap.filePath, s.username);
    if (!reset) throw new Error('[reset] native wipe refused — archive unverifiable on this lane');
    wipeLocalOperational();
    await auditSessionEvent(s.username, 'profile.change', `danger: guarded clean-start by owner — archive ${snap.filename}, numbering restarts 000001`);
    window.location.reload();
    return reset;
  }, [wipeLocalOperational, sessionRef]);

  const generateDailyZReport = useCallback((): DailyZReport => {
    // F2 (v1.4.5): the legal day is Africa/Algiers local — edge-hour rows
    // land in the local day, same window the server aggregates.
    const today = fiscalDayISO(new Date());
    // X1 (cross-audit): provisional DRAFT rows are not fiscal yet — the server
    // aggregates, the close verifier and the journal all exclude them.
    const todaySales = sales.filter(s => fiscalDayISO(new Date(s.created_at)) === today && s.status === 'COMPLETED' && !s.is_provisional);
    const todaySettlements = settlements.filter(st => fiscalDayISO(new Date(st.date)) === today);

    let totalHT = 0;
    let totalTVA = 0;
    let totalTimbre = 0;
    let totalTTC = 0;

    let tva0Base = 0;
    let tva9Base = 0;
    let tva9Amount = 0;
    let tva19Base = 0;
    let tva19Amount = 0;

    let totalEspeces = 0;
    let totalCIB = 0;
    let totalCreditNew = 0;

    for (const sale of todaySales) {
      totalHT += sale.total_ht;
      totalTVA += sale.total_tva;
      totalTimbre += sale.timbre_fiscal;
      totalTTC += sale.total_ttc;

      if (sale.tva_breakdown) {
        if (sale.tva_breakdown[0]) tva0Base += sale.tva_breakdown[0].base_ht;
        if (sale.tva_breakdown[9]) {
          tva9Base += sale.tva_breakdown[9].base_ht;
          tva9Amount += sale.tva_breakdown[9].tva_amount;
        }
        if (sale.tva_breakdown[19]) {
          tva19Base += sale.tva_breakdown[19].base_ht;
          tva19Amount += sale.tva_breakdown[19].tva_amount;
        }
      }

      if (sale.payment_method === 'ESPECES') {
        totalEspeces += sale.total_ttc;
      } else if (sale.payment_method === 'CIB' || sale.payment_method === 'DAHABIYA') {
        totalCIB += sale.total_ttc;
      } else if (sale.payment_method === 'CREDIT') {
        totalCreditNew += sale.total_ttc;
      }
    }

    // #004: ESPECES-only, timbre included (total_collected) — byte-aligned
    // with computeDayAggregates (total_collected_ct) for the close check.
    const settledTotal = todaySettlements
      .filter(st => st.payment_method === 'ESPECES')
      .reduce((sum, st) => sum + (st.total_collected ?? st.amount), 0);

    const report: DailyZReport = {
      date: today,
      report_number: `Z-${today.replace(/-/g, '')}-01`,
      closed_at: new Date().toLocaleTimeString(),
      sales_count: todaySales.length,
      total_ht: Math.round(totalHT * 100) / 100,
      total_tva: Math.round(totalTVA * 100) / 100,
      total_timbre: totalTimbre,
      total_ttc: Math.round(totalTTC * 100) / 100,
      tva_0_base: Math.round(tva0Base * 100) / 100,
      tva_9_base: Math.round(tva9Base * 100) / 100,
      tva_9_amount: Math.round(tva9Amount * 100) / 100,
      tva_19_base: Math.round(tva19Base * 100) / 100,
      tva_19_amount: Math.round(tva19Amount * 100) / 100,
      total_especes: Math.round(totalEspeces * 100) / 100,
      total_cib_dahabiya: Math.round(totalCIB * 100) / 100,
      total_credit_granted: Math.round(totalCreditNew * 100) / 100,
      total_credit_settled: Math.round(settledTotal * 100) / 100,
    };

    return report;
  }, [sales, settlements]);

  // Live accounting summary
  const accountingSummary = useMemo(() => {
    return calculateAccountingSummary(
      sales,
      purchases,
      products,
      clients,
      suppliers,
      settlements,
      supplierPayments,
      expenses
    );
  }, [sales, purchases, products, clients, suppliers, settlements, supplierPayments, expenses]);

  const value = useMemo<SaleContextType>(() => ({
    sales,
    selectedClient,
    setSelectedClient,
    heldCarts,
    holdCurrentCart,
    restoreHeldCart,
    deleteHeldCart,
    currentPrintSale,
    printModalType,
    openPrintModal,
    closePrintModal,
    lastSettlementQuittance,
    closeSettlementQuittance,
    pendingWeight,
    setPendingWeight,
    triggerPinnedSlot,
    refreshPins,
    scanBarcode,
    clearCart,
    completeSale,
    completeSaleFiscal,
    voidSale,
    settleClientDebt,
    ledgerParity,
    verifyLedgerParity,
    outboxPending,
    outboxFailed,
    outboxEntries,
    refreshOutbox,
    retryOutboxDrain,
    discardOutboxEntry,
    accountingSummary,
    generateDailyZReport,
    factoryResetDemo,
    factoryResetSafe,
  }), [
    sales, selectedClient, heldCarts,
    holdCurrentCart, restoreHeldCart, deleteHeldCart, currentPrintSale,
    printModalType, openPrintModal, closePrintModal, lastSettlementQuittance,
    closeSettlementQuittance, pendingWeight, triggerPinnedSlot, refreshPins,
    scanBarcode, clearCart, completeSale, completeSaleFiscal, voidSale,
    settleClientDebt, ledgerParity, verifyLedgerParity, outboxPending,
    outboxFailed, outboxEntries, refreshOutbox, retryOutboxDrain,
    discardOutboxEntry, accountingSummary, generateDailyZReport,
    factoryResetDemo, factoryResetSafe,
  ]);

  return <SaleContext.Provider value={value}>{children}</SaleContext.Provider>;
};

export function useSale(): SaleContextType {
  const ctx = useContext(SaleContext);
  if (!ctx) throw new Error('useSale must be used within a <SaleProvider>');
  return ctx;
}
