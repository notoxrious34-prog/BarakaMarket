/**
 * Field-audit 2026-12-19 (L-AK2): the activation path must accept the keys
 * the desk actually issues. Proven breaks, fixed here as regressions:
 *  1. Boot re-assessment used validateLicense (v1 AK- only) — every genuine
 *     AK2 envelope key assessed cryptoOk=false and locked the till.
 *  2. The activation input capped at 92 chars — AK2 keys (299+ chars) were
 *     truncated on paste/typing and could never activate.
 *  3. The SQLite mirror cap (512) silently dropped long AK2 records.
 *  4. A successful activation never bumped licenseRev, so the boot verdict
 *     never re-ran and the lane gate stayed published as denied.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessStoredLicense } from './license-verify';
import { validateAnyLicense } from './license-verify';
import {
  envelopeFromInput, buildEnvelopePayload, formatEnvelopeKey,
} from './license-envelope';
import { buildLicensePayload, formatActivationKey } from './licensing';
import { LICENSE_META_MAX_LEN } from './license-store';
import type { StoredLicense } from './license-store';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf8');

const H1 = 'BM-AAAA-BBBB-CCCC-DDDD';
const H2 = 'BM-1111-2222-3333-4444';
const STORE = 'Epicerie Nour';

function mintEphemeral() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const pubRaw = Buffer.from(pubDer.subarray(pubDer.length - 32)).toString('hex');
  const sig = (msg: Uint8Array): string =>
    crypto.sign(null, Buffer.from(msg), privateKey).toString('base64url');
  return { sig, pubRaw };
}

describe('field-audit L-AK2: AK2 keys survive the whole activation path', () => {
  const { sig, pubRaw } = mintEphemeral();
  const env = envelopeFromInput(STORE, {
    tier: 'PERP', issuedMs: 1700000000000, hwid1: H1, hwid2: H2,
  })!;
  const ak2 = formatEnvelopeKey(env, sig(buildEnvelopePayload(env)));
  const v1 = formatActivationKey(sig(buildLicensePayload(STORE, H1)));

  it('AK2 transport key cannot fit the old 92-char input cap', () => {
    assert.ok(ak2.length > 250, `AK2 key is ${ak2.length} chars — input must accept it whole`);
    assert.ok(v1.length <= 92, 'v1 keys still fit');
  });

  it('boot assessor (validateAnyLicense) accepts a genuine AK2 on its machine', async () => {
    const rec: StoredLicense = {
      status: 'ACTIVATED', storeName: STORE, key: ak2, hwid: H1, installedAtMs: 1,
    };
    const a = await assessStoredLicense(rec, H1, (s, h, k) => validateAnyLicense(s, h, k, Date.now(), pubRaw));
    assert.equal(a.cryptoOk, true);
    assert.equal(a.drift, false);
  });

  it('boot assessor accepts a genuine AK2 spare-slot activation', async () => {
    const rec: StoredLicense = {
      status: 'ACTIVATED', storeName: STORE, key: ak2, hwid: H2, installedAtMs: 1,
    };
    const a = await assessStoredLicense(rec, H2, (s, h, k) => validateAnyLicense(s, h, k, Date.now(), pubRaw));
    assert.equal(a.cryptoOk, true);
    assert.equal(a.drift, false);
  });

  it('boot assessor still accepts v1 and still rejects forged AK2/AK keys', async () => {
    const now = 1750000000000;
    assert.equal(await validateAnyLicense(STORE, H1, v1, now, pubRaw), true);
    assert.equal(await validateAnyLicense(STORE, H1, ak2, now, pubRaw), true);
    assert.equal(await validateAnyLicense(STORE, H1, `AK2-${'A'.repeat(40)}.${'A'.repeat(86)}`, now, pubRaw), false);
    assert.equal(await validateAnyLicense(STORE, H1, `AK-${'A'.repeat(86)}`, now, pubRaw), false);
  });

  it('mirror cap fits a worst-case AK2 record (long store + spare slot)', () => {
    const longStore = 'SUPERETTE'.padEnd(80, ' X');
    const e2 = envelopeFromInput(longStore, {
      tier: 'SUPPORT12', issuedMs: 1700000000000, expiresMs: 1800000000000,
      maxVer: '2.9.9', hwid1: H1, hwid2: H2,
    })!;
    const k2 = formatEnvelopeKey(e2, sig(buildEnvelopePayload(e2)));
    const payload = JSON.stringify({
      status: 'ACTIVATED', storeName: longStore, key: k2, hwid: H1, installedAtMs: 1700000000000,
    });
    assert.ok(LICENSE_META_MAX_LEN >= payload.length,
      `mirror cap ${LICENSE_META_MAX_LEN} must fit worst-case record ${payload.length}`);
  });

  it('activation input accepts AK2 whole (no legacy 92-char truncation)', () => {
    const view = read('src/components/License/LicenseManagerView.tsx');
    assert.ok(!view.includes('maxLength={92}'), 'legacy 92-char cap must be gone');
    assert.ok(view.includes('AK2-…'), 'placeholder must advertise AK2');
  });

  it('successful activation bumps the license revision (boot verdict re-runs)', () => {
    const session = read('src/context/SessionContext.tsx');
    assert.ok(/refreshLicense/.test(session), 'SessionContext must expose a license refresh');
    const view = read('src/components/License/LicenseManagerView.tsx');
    assert.ok(/refreshLicense\(\)/.test(view), 'activation must call refreshLicense()');
  });

  it('boot assessment routes through the any-format verifier', () => {
    const session = read('src/context/SessionContext.tsx');
    assert.ok(session.includes('validateAnyLicense'), 'boot must verify v1 AND AK2');
  });

  it('license mirror routes through the single token-aware meta writer (M-L2)', () => {
    const store = read('src/core/license-store.ts');
    // The write path (saveStoredLicense) must not hand-roll its own POST.
    const saveIdx = store.indexOf('export function saveStoredLicense');
    const endIdx = store.indexOf('export async function restoreLicenseFromSqlite', saveIdx);
    const saveBody = store.slice(saveIdx, endIdx > saveIdx ? endIdx : saveIdx + 900);
    assert.ok(!saveBody.includes('/api/meta/'), 'no hand-rolled mirror fetch in save path');
    assert.ok(store.includes('writeMetaKv'), 'mirror must use the shared metaSet path');
  });

  it('M-L1: maxVer breach at boot is a WARNING (never a lock) with the cap named', async () => {
    const capped = envelopeFromInput(STORE, {
      tier: 'PERP', issuedMs: 1700000000000, hwid1: H1, maxVer: '1.0.0',
    })!;
    const cappedKey = formatEnvelopeKey(capped, sig(buildEnvelopePayload(capped)));
    const rec: StoredLicense = {
      status: 'ACTIVATED', storeName: STORE, key: cappedKey, hwid: H1, installedAtMs: 1,
    };
    const a = await assessStoredLicense(rec, H1,
      (s, h, k) => validateAnyLicense(s, h, k, Date.now(), pubRaw), [], '9.9.9');
    assert.equal(a.cryptoOk, true);
    assert.equal(a.maxVerBreached, '1.0.0');
    // A key capped above the running version: no warning.
    const b = await assessStoredLicense(rec, H1,
      (s, h, k) => validateAnyLicense(s, h, k, Date.now(), pubRaw), [], '0.9.0');
    assert.equal(b.maxVerBreached, null);
    // v1 keys carry no cap: never warned.
    const v1rec: StoredLicense = {
      status: 'ACTIVATED', storeName: STORE, key: v1, hwid: H1, installedAtMs: 1,
    };
    const c = await assessStoredLicense(v1rec, H1,
      (s, h, k) => validateAnyLicense(s, h, k, Date.now(), pubRaw), [], '9.9.9');
    assert.equal(c.maxVerBreached, null);
  });

  it('M-L1: SessionContext exposes the warning and NEVER locks on it', () => {
    const session = read('src/context/SessionContext.tsx');
    assert.ok(session.includes('licenseMaxVerWarning'), 'context must expose the maxVer warning');
    assert.ok(session.includes('maxVerBreached'), 'boot verdict must be published');
    const brokenLine = session.split('\n').find(l => l.includes('setLicenseBroken(true)')) ?? '';
    assert.ok(!brokenLine.includes('maxVer'), 'maxVer must not feed the hard lock');
  });

  it('machine seed is sealed into localStorage at creation (stable HWID)', () => {
    const store = read('src/core/license-store.ts');
    assert.ok(store.includes('SEED_KEY'), 'seed key referenced');
    // The creation branch must persist within a few lines of minting the seed.
    const seedIdx = store.indexOf('seed = Array.from(bytes)');
    const sealIdx = store.indexOf('s.setItem(SEED_KEY, seed)', seedIdx);
    assert.ok(seedIdx >= 0 && sealIdx > seedIdx && sealIdx - seedIdx < 400,
      'fresh seed must be persisted in the same call that creates it');
  });
});
