import { describe, it } from 'node:test';
import assert from 'node:assert';
import { nextBRNumber, validateReceptionPaymentCt, validateSupplierPaymentCt, supplierBalanceAfterCt, isValidNIF, SeqStorage } from './supplier-finance.js';

const mem = (init: Record<string, string> = {}): SeqStorage => {
  const m = new Map(Object.entries(init));
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } };
};

describe('supplier-finance: M1 monotonic BR numbers', () => {
  it('seeds from existing then stays monotonic across deletes', () => {
    const s = mem();
    assert.equal(nextBRNumber(s, 2026, ['BR-2026-0001', 'BR-2026-0002']), 'BR-2026-0003');
    // delete BR-2026-0003 happened (not in existing) — counter still advances
    assert.equal(nextBRNumber(s, 2026, ['BR-2026-0001', 'BR-2026-0002']), 'BR-2026-0004');
  });
  it('starts at 0001 on a clean shop and ignores other years', () => {
    const s = mem();
    assert.equal(nextBRNumber(s, 2026, ['BR-2025-0041']), 'BR-2026-0001');
  });
});

// M-F2 (ADR-059): guards operate in INTEGER CENTIMES. The old float guards
// accepted a sub-centime overpay (tolerance 0.005 DZD = 0.5ct) and were fed
// float sums whose line math drifts a full centime from the fiscal core
// (measured: 0.5 x 19.99 HT -> 9.99 float vs 1000ct integer). Money crossing
// the supplier lane must be integer centimes at the guard boundary.
describe('supplier-finance: M-F2 integer-centime guards', () => {
  it('reception guard refuses ANY overpay in centimes, accepts exact/partial', () => {
    assert.throws(() => validateReceptionPaymentCt(179400, 179401), /overpayment/);
    validateReceptionPaymentCt(179400, 179400);
    validateReceptionPaymentCt(179400, 0);
    validateReceptionPaymentCt(179400, 100000);
    assert.throws(() => validateReceptionPaymentCt(179400, -1), />= 0/);
    assert.throws(() => validateReceptionPaymentCt(179400, 100.5), /integer/);
    assert.throws(() => validateReceptionPaymentCt(179400.5, 0), /integer/);
  });
  it('supplier guard refuses overpay and non-positive amounts in centimes', () => {
    assert.throws(() => validateSupplierPaymentCt(50000, 50001), /overpayment/);
    validateSupplierPaymentCt(50000, 50000);
    validateSupplierPaymentCt(50000, 1);
    assert.throws(() => validateSupplierPaymentCt(50000, 0), /> 0/);
    assert.throws(() => validateSupplierPaymentCt(50000, -5), /> 0/);
    assert.throws(() => validateSupplierPaymentCt(-1, 10), /bad balance/);
    assert.throws(() => validateSupplierPaymentCt(50000, 10.5), /integer/);
  });
  it('balance movement is exact integer math, floored at zero, refuses fractions', () => {
    assert.equal(supplierBalanceAfterCt(4200000, 1850000), 6050000);
    assert.equal(supplierBalanceAfterCt(4200000, -4200000), 0);
    assert.equal(supplierBalanceAfterCt(100, -999999), 0);
    assert.throws(() => supplierBalanceAfterCt(100.5, 10), /integer/);
    assert.throws(() => supplierBalanceAfterCt(100, 0.5), /integer/);
    // The measured float-drift case: 0.5 x 19.99 HT is 1000ct, never 999ct.
    assert.equal(supplierBalanceAfterCt(0, 1000), 1000);
  });
});

describe('supplier-finance: M7 NIF', () => {
  it('accepts empty, requires exactly 15 digits', () => {
    assert.equal(isValidNIF(''), true);
    assert.equal(isValidNIF('000216001234567'), true);
    assert.equal(isValidNIF('123'), false);
    assert.equal(isValidNIF('00021600123456A'), false);
    assert.equal(isValidNIF('0002160012345678'), false);
  });
});
