/**
 * Baraka Market — stored-license assessment (L1-fix, v1.4.5).
 * Trust-on-read is over: an ACTIVATED flag in localStorage proves nothing
 * until the key re-verifies. Two tiers:
 *   crypto — the key's Ed25519 signature over (store || ACTIVATION hwid);
 *   drift  — the activation HWID vs this machine. Owner decision (v1.4.5):
 *            drift on a KNOWN activation HWID locks the till until
 *            re-activation; legacy records with NO hwid stay grandfathered
 *            (warning only, never a lock).
 * The verifier is injected so every rule is unit-tested without crypto.
 *
 * @module core/license-verify
 */
import type { StoredLicense } from './license-store';
import { validateLicense, verifyEd25519Signature, buildLicensePayload, BARAKA_PUBLIC_KEY } from './licensing';
import { validateEnvelopeKey, parseEnvelopeKey } from './license-envelope';

/** Tiny semver compare (1.9.0 vs 2.9.9) — shared by boot + activation UI. */
export function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0) ? 1 : -1;
  }
  return 0;
}

/**
 * Any-format verifier (field-audit L-AK2): v1 (`AK-…`) OR v2 envelope
 * (`AK2-…`, either slot). The boot assessor MUST route through this —
 * `validateLicense` alone rejects every genuine AK2 key (its regex is
 * v1-only), which falsely locked activated shops at every restart.
 */
export async function validateAnyLicense(
  storeName: string, hwid: string, key: string, nowMs: number = Date.now(),
  pubkeyHex: string = BARAKA_PUBLIC_KEY,
): Promise<boolean> {
  const k = key.trim();
  if (k.startsWith('AK2-')) return (await validateEnvelopeKey(storeName, hwid, k, nowMs, pubkeyHex)).ok;
  if (pubkeyHex !== BARAKA_PUBLIC_KEY) {
    return verifyEd25519Signature(pubkeyHex, buildLicensePayload(storeName, hwid), k.slice(3));
  }
  return validateLicense(storeName, hwid, k);
}

export interface LicenseAssessment {
  /** Signature genuinely covers (store || ACTIVATION hwid). */
  cryptoOk: boolean;
  /** Activation HWID differs from this machine (or is absent legacy). */
  drift: boolean;
  /**
   * ADR-050 migration: the activation HWID matches a KNOWN legacy formula
   * (e.g. browser-UA sources before the native anchor) — genuine key on an
   * upgraded client, NOT a clone. Warning-only, never a lock.
   */
  migrated?: boolean;
  /**
   * M-L1 (field-audit): AK2 ceiling breached by the running version —
   * WARNING ONLY (disclosed in UI), never a lock. The activation-time hard
   * check stays in the License view; boot must not brick a paying shop
   * after an update. Null when uncapped (v1 / PERP without maxVer) or in range.
   */
  maxVerBreached?: string | null;
}

export async function assessStoredLicense(
  rec: StoredLicense,
  currentHwid: string,
  verify: (storeName: string, hwid: string, key: string) => Promise<boolean>,
  legacyHwids: string[] = [],
  runningVersion?: string,
): Promise<LicenseAssessment> {
  const activationHwid = rec.hwid?.trim() ? rec.hwid.trim() : currentHwid;
  const cryptoOk = await verify(rec.storeName, activationHwid, rec.key);
  const drift = !rec.hwid?.trim() ? true : rec.hwid.trim() !== currentHwid;
  const migrated = drift && cryptoOk && !!rec.hwid?.trim() && legacyHwids.includes(rec.hwid.trim());
  let maxVerBreached: string | null = null;
  if (runningVersion && cryptoOk && rec.key.trim().startsWith('AK2-')) {
    const env = parseEnvelopeKey(rec.key)?.env;
    if (env?.maxVer && cmpVersion(runningVersion, env.maxVer) > 0) maxVerBreached = env.maxVer;
  }
  return { cryptoOk, drift, migrated, maxVerBreached };
}
