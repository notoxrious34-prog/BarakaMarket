/**
 * Baraka Market — supplier finance kernel (M-fixes, institutional audit).
 * Pure helpers for the supplier lane: BR numbering, payment guards, NIF.
 * Storage access is injected (localStorage in prod, Map-backed in tests).
 *
 * M-F2 (ADR-059): ALL supplier money guards run in INTEGER CENTIMES.
 * The legacy float-DZD guards were removed once every call site moved
 * to the *Ct guards — float money (and its 0.5ct tolerance window) has
 * no place in the supplier lane.
 *
 * @module core/supplier-finance
 */
import { assertIntegerCentimes, type Centimes } from './money.js';

export interface SeqStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const BR_PREFIX = 'baraka_seq_BR_';
const pad4 = (n: number): string => String(n).padStart(4, '0');

/**
 * M1-fix: monotonic BR numbers that survive deletes/reloads.
 * First run seeds from the highest existing BR-<year>-XXXX suffix, then the
 * counter is the single source (never purchases.length-based).
 */
export function nextBRNumber(store: SeqStorage, year: number, existing: string[]): string {
  const key = `${BR_PREFIX}${year}`;
  let last = 0;
  try {
    last = parseInt(store.getItem(key) ?? '0', 10) || 0;
  } catch { last = 0; }
  if (last <= 0) {
    const re = new RegExp(`^BR-${year}-(\\d{4})$`);
    for (const inv of existing) {
      const m = re.exec((inv ?? '').trim());
      if (m) last = Math.max(last, parseInt(m[1], 10));
    }
  }
  const next = last + 1;
  try { store.setItem(key, String(next)); } catch { /* storage full — still monotonic in-memory */ }
  return `BR-${year}-${pad4(next)}`;
}

/**
 * M-F2 (ADR-059): reception payment guard in INTEGER CENTIMES.
 * No tolerance window: one centime over the total refuses. Non-integer
 * inputs refuse by name (assertIntegerCentimes).
 */
export function validateReceptionPaymentCt(totalTtcCt: Centimes, paidAmountCt: Centimes): void {
  assertIntegerCentimes(totalTtcCt, 'total_ttc_ct');
  assertIntegerCentimes(paidAmountCt, 'amount_paid_ct');
  if (paidAmountCt < 0) throw new Error('[reception] amount paid must be >= 0');
  if (totalTtcCt < 0) throw new Error('[reception] bad total');
  if (paidAmountCt > totalTtcCt) throw new Error('[reception] overpayment refused — settle the remainder via supplier payment');
}

/**
 * M-F2 (ADR-059): supplier settlement guard in INTEGER CENTIMES.
 * Amount must be in (0, balance]; non-integers refuse by name.
 */
export function validateSupplierPaymentCt(balanceDueCt: Centimes, amountCt: Centimes): void {
  assertIntegerCentimes(balanceDueCt, 'balance_due_ct');
  assertIntegerCentimes(amountCt, 'amount_ct');
  if (amountCt <= 0) throw new Error('[supplier-pay] amount must be > 0');
  if (balanceDueCt < 0) throw new Error('[supplier-pay] bad balance');
  if (amountCt > balanceDueCt) throw new Error('[supplier-pay] overpayment refused — amount exceeds the balance due');
}

/**
 * M-F2 (ADR-059): exact supplier-debt movement in integer centimes.
 * Positive delta adds debt (reception/edit-up), negative removes it
 * (payment/edit-delete); the balance never goes below zero. All inputs
 * must be integer centimes — fractional centimes refuse by name instead
 * of being silently rounded (the old Math.round(x*100)/100 drift).
 */
export function supplierBalanceAfterCt(balanceDueCt: Centimes, deltaCt: Centimes): Centimes {
  assertIntegerCentimes(balanceDueCt, 'balance_due_ct');
  assertIntegerCentimes(deltaCt, 'delta_ct');
  const next = balanceDueCt + deltaCt;
  return next > 0 ? next : 0;
}

/** M7-fix: Algerian NIF is exactly 15 digits (empty = not provided). */
export function isValidNIF(nif: string): boolean {
  const t = (nif ?? '').trim();
  if (t === '') return true;
  return /^\d{15}$/.test(t);
}
