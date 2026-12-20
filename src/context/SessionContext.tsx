/**
 * Baraka Market — shell session context (P0 context split, outer layer).
 * Owns ONLY the operator session, shell prefs (language/theme) and the
 * update badge. Session touches (touchSession per fiscal commit) re-render
 * just these subscribers — catalog and sale-flow consumers are isolated in
 * AdminContext / SaleContext. The value object is memoized; mutators are
 * useCallback-stable. Guard primitives (sessionRef / requirePerm /
 * cashierStamp / auditFiscal) are exposed for the inner contexts.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { loginUser, listSessionUsers, changeSessionPin, auditSessionEvent, type SessionUser } from '../core/session-authority.js';
import { can, type Session } from '../core/rbac.js';
import { resilientSetItem } from '../core/safe-persist';
import { isTauriRuntime, probeFiscalAuthority, type AuthorityStatus } from '../core/fiscal-authority';
import { APP_VERSION } from '../core/version';
import { detectVersionShift } from '../core/version-change';
import { checkForUpdate } from '../core/update-lane';
import { computeHwid, collectBrowserFingerprint, validateLicense } from '../core/licensing';
import { getOrCreateMachineSeed, getInstallEpochMs, loadStoredLicense, restoreLicenseFromSqlite, saveStoredLicense } from '../core/license-store';
import { ensureMachineSeed, collectMachineFacts, nativeParts, publishLicenseGate } from '../core/machine-authority';
import { assessStoredLicense, validateAnyLicense } from '../core/license-verify';
import type { Sale } from '../types';
import { STORAGE_KEYS } from './store-keys';

export interface SessionContextType {
  session: Session | null;
  sessionLocked: boolean;
  lockNotice: string;
  sessionUsers: SessionUser[];
  rotationNotice: { daysLeft: number; username: string } | null;
  dismissRotationNotice: () => void;
  lockSession: () => void;
  login: (username: string, pin: string) => Promise<
    | { ok: true }
    | { ok: false; locked: boolean; mustChange?: { userId: number; username: string } }
  >;
  logout: () => Promise<void>;
  unlockSession: (pin: string) => Promise<boolean>;
  changeOwnPin: (oldPin: string, newPin: string) => Promise<boolean>;
  refreshSessionUsers: () => Promise<void>;
  language: 'ar' | 'fr';
  theme: 'dark' | 'light';
  toggleLanguage: () => void;
  toggleTheme: () => void;
  updateAvailable: { version: string; notes: string | null } | null;
  dismissUpdateBadge: () => void;
  /** P0 (AR2): shell-owned nav — the shell never subscribes to the sale flow. */
  activeView: 'pos' | 'products' | 'clients' | 'suppliers' | 'accounting' | 'reports' | 'license' | 'settings' | 'shifts' | 'returns' | 'sales';
  setActiveView: (view: 'pos' | 'products' | 'clients' | 'suppliers' | 'accounting' | 'reports' | 'license' | 'settings' | 'shifts' | 'returns' | 'sales') => void;
  /** Deep-link channel: footer badge → settings view, 'data' tab (MAJ). */
  settingsTabRequest: string | null;
  setSettingsTabRequest: (t: string | null) => void;
  /** Shell hardware state (scale plateau) + fiscal posture (probe result). */
  isHardwareScaleActive: boolean;
  setHardwareScaleActive: (active: boolean) => void;
  scaleWeightGrams: number;
  setScaleWeightGrams: (grams: number) => void;
  /**
   * Gate-02 TASK 1: dynamic authority. FISCAL_SQLITE when the native shell
   * (Tauri invoke db_status) or the local loopback WAL lane answers;
   * PROVISIONAL (amber banner) otherwise. Green badge renders while fiscal.
   */
  authority: AuthorityStatus;
  isFiscalMode: boolean;
  /** Gate-03 TASK 3: license snapshot for the Navbar trial badge. */
  licenseActivated: boolean;
  trialRemaining: { sales: number; days: number };
  /** ADR-002-MKT: hard trial expiry — POS checkout blocked while true. */
  isTrialExpired: boolean;
  /** ADR-050 P4: inside the 3-day grace after trial exhaustion (banner, sales open). */
  inGrace: boolean;
  /** ADR-050 P4: clock rollback detected (monotonic ratchet) — hard lock. */
  licenseTampered: boolean;
  /** L1-fix: stored ACTIVATED re-verified (forged key => treated as expired). */
  licenseBroken: boolean;
  /** L-drift: activation HWID differs from this machine (lock iff hwid known). */
  licenseDrift: boolean;
  /** L1 detail: last Ed25519 re-verification passed (false => forged/corrupt). */
  licenseCryptoOk: boolean;
  /** M-L1: AK2 maxVer ceiling breached by running version (warning only, cap named) — never locks. */
  licenseMaxVerWarning: string | null;
  /** Field-audit L-AK2: re-run the boot license assessment now (activation just saved a new record). */
  refreshLicense: () => void;
  /** Read-only guard access to the live session (perm checks in inner contexts). */
  sessionRef: React.MutableRefObject<Session | null>;
  touchSession: () => void;
  requirePerm: (perm: 'expense.record' | 'worker.manage' | 'payroll.settle') => Session;
  cashierStamp: () => { cashier_id: string; cashier_name: string };
  auditFiscal: (action: 'sale.commit' | 'settlement.commit' | 'sale.void' | 'sale.adopt' | 'ledger.heal', detail: string) => void;
}

const SessionContext = createContext<SessionContextType | null>(null);

const SESSION_KEY = 'baraka_session_v1';

/**
 * Completed-sale count for the trial budget — read from the persisted cache
 * (the sale flow's source after persist), never from React state: Session is
 * the outer provider and must not subscribe to the inner sale flow. The sale
 * flow dispatches `baraka:sales-changed` after every commit; focus re-checks.
 */
function readCompletedSalesCount(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SALES);
    if (!raw) return 0;
    return (JSON.parse(raw) as Sale[]).filter(s => s.status === 'COMPLETED').length;
  } catch {
    return 0;
  }
}

export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // T8 (ADR-031): authenticated session. Persisted across reloads (never the
  // PIN — only the verified identity + timestamps). Owner order 2026-11-03:
  // manual lock only — no idle timeout (lastActivityAt still refreshes on
  // fiscal commits for the audit trail).
  const [session, setSession] = useState<Session | null>(() => {
    try {
      const saved = localStorage.getItem(SESSION_KEY);
      if (!saved) return null;
      const s = JSON.parse(saved) as Session;
      if (typeof s.userId !== 'number' || typeof s.username !== 'string' || !s.role) return null;
      return s.lastActivityAt > 0 ? s : null;
    } catch {
      return null;
    }
  });
  const [sessionLocked, setSessionLocked] = useState(false);
  // B2: explains WHY a lock-screen unlock bounced (e.g. stale default PIN).
  const [lockNotice, setLockNotice] = useState('');
  const [sessionUsers, setSessionUsers] = useState<SessionUser[]>([]);
  /** v1.5.1 §4: rotation reminder banner (dismissible, re-armed each login). */
  const [rotationNotice, setRotationNotice] = useState<{ daysLeft: number; username: string } | null>(null);
  const dismissRotationNotice = useCallback((): void => setRotationNotice(null), []);
  const sessionRef = useRef<Session | null>(session);
  sessionRef.current = session;

  useEffect(() => {
    try {
      if (session) resilientSetItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch { /* private mode */ }
  }, [session]);

  const touchSession = useCallback(() => {
    setSession(prev => (prev ? { ...prev, lastActivityAt: Date.now() } : prev));
  }, []);

  // Owner order (2026-11-03): the shop locks MANUALLY ONLY (navbar lock
  // button). No idle timer — auto-lock was destroying in-progress work
  // (the takeover unmounted the POS). Security tradeoff accepted by owner:
  // a walked-away terminal stays open until the cashier locks it.
  // (Previously: 60s ticker vs SESSION_IDLE_MS — removed, do not re-add
  // without an explicit owner order.)

  const login = useCallback(async (username: string, pin: string) => {
    const r = await loginUser(username.trim(), pin);
    if (!r.ok) return r;
    // v1.5.1 §3+§4: must-change flows (temp-PIN flag or rotation window due).
    if (r.user.must_change_pin === 1 || r.user.rotation_due === true) {
      return { ok: false as const, locked: false, mustChange: { userId: r.user.id, username: r.user.username } };
    }
    setSessionLocked(false);
    setLockNotice('');
    // v1.5.1 §4: 7-day rotation reminder — silent otherwise.
    const left = r.user.rotation_days_left;
    setRotationNotice(
      typeof left === 'number' && left >= 0 && left <= 7
        ? { daysLeft: left, username: r.user.username }
        : null,
    );
    setSession({
      userId: r.user.id, username: r.user.username, displayName: r.user.display_name,
      role: r.user.role, loginAt: Date.now(), lastActivityAt: Date.now(),
    });
    return { ok: true as const };
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    const s = sessionRef.current;
    if (s) await auditSessionEvent(s.username, 'logout');
    setSessionLocked(false);
    setSession(null);
    setSessionUsers([]);
    setRotationNotice(null);
  }, []);

  const [language, setLanguage] = useState<'ar' | 'fr'>(() => {
    try {
      return (localStorage.getItem(STORAGE_KEYS.LANG) as 'ar' | 'fr') || 'ar';
    } catch {
      return 'ar';
    }
  });

  const unlockSession = useCallback(async (pin: string): Promise<boolean> => {
    const s = sessionRef.current;
    if (!s) return false;
    const r = await loginUser(s.username, pin);
    if (!r.ok) return false;
    // B2 fix: a stale lock-screen session with must_change_pin=1 used to die
    // here with a misleading "wrong code". Reset to full login instead — the
    // proven forced-change flow takes over from there.
    if (r.user.must_change_pin === 1 || r.user.rotation_due === true) {
      await logout();
      setLockNotice(language === 'ar'
        ? 'الرمز يحتاج تغييراً — سجّل الدخول برقمك ثم اختر رمزاً جديداً'
        : 'Le code doit être changé — connectez-vous puis choisissez un code');
      return false;
    }
    setSession({ ...s, loginAt: Date.now(), lastActivityAt: Date.now() });
    setSessionLocked(false);
    await auditSessionEvent(s.username, 'session.unlock');
    return true;
  }, [language, logout]);

  const changeOwnPin = useCallback(async (oldPin: string, newPin: string): Promise<boolean> => {
    const s = sessionRef.current;
    if (!s) return false;
    const ok = await changeSessionPin(s.userId, oldPin, newPin);
    if (ok) await auditSessionEvent(s.username, 'pin.change');
    return ok;
  }, []);

  const refreshSessionUsers = useCallback(async (): Promise<void> => {
    const list = await listSessionUsers();
    if (list) setSessionUsers(list);
  }, []);

  const lockSession = useCallback((): void => {
    const s = sessionRef.current;
    if (!s) return;
    setSessionLocked(true);
    void auditSessionEvent(s.username, 'session.lock', 'manual');
  }, []);

  // T10 (ADR-033): light transactional audit. Fiscal events land in audit_log
  // with the live operator — fire-and-forget (exe: invoke audit_log;
  // token-less browser: dropped silently, the void/Z server lanes cover it).
  const auditFiscal = useCallback((action: 'sale.commit' | 'settlement.commit' | 'sale.void' | 'sale.adopt' | 'ledger.heal', detail: string): void => {
    const actor = sessionRef.current?.username ?? 'till';
    void auditSessionEvent(actor, action, detail);
  }, []);

  // T8: the operator stamp every fiscal AND provisional row carries.
  const cashierStamp = useCallback(() => {
    const s = sessionRef.current;
    return {
      cashier_id: s ? `U-${s.userId}` : 'C-00',
      cashier_name: s ? s.displayName : '—',
    };
  }, []);

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return (localStorage.getItem(STORAGE_KEYS.THEME) as 'dark' | 'light') || 'dark';
    } catch {
      return 'dark';
    }
  });

  // Synchronize direction and language attribute
  useEffect(() => {
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = language;
    resilientSetItem(STORAGE_KEYS.LANG, language);
  }, [language]);

  // Synchronize theme class on html
  useEffect(() => {
    if (theme === 'light') {
      document.documentElement.classList.add('light');
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    }
    resilientSetItem(STORAGE_KEYS.THEME, theme);
  }, [theme]);

  const toggleLanguage = useCallback(() => {
    setLanguage(prev => (prev === 'ar' ? 'fr' : 'ar'));
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // ADR-048: silent update badge — Tauri shell only, boot + every 6h, one
  // small JSON, failures silent. No audit row: only user-initiated checks
  // audit (UpdateManagerView); a 6h heartbeat would spam the journal.
  const [updateAvailable, setUpdateAvailable] = useState<{ version: string; notes: string | null } | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    const stampKey = 'baraka_update_stamp';
    const dismissedKey = 'baraka_update_dismissed';
    const poll = async () => {
      try {
        const last = Number(localStorage.getItem(stampKey) ?? 0);
        if (Date.now() - last < 6 * 3600 * 1000) return;
        const r = await checkForUpdate(APP_VERSION);
        try { localStorage.setItem(stampKey, String(Date.now())); } catch { /* private mode */ }
        if (!alive) return;
        const dismissed = (() => { try { return localStorage.getItem(dismissedKey); } catch { return null; } })();
        if (r.status.available && r.status.latest && r.status.latest !== dismissed) {
          setUpdateAvailable({ version: r.status.latest, notes: r.status.notes });
        }
      } catch { /* silent: CDN hiccups never nag the cashier */ }
    };
    void poll();
    const timer = setInterval(() => { void poll(); }, 6 * 3600 * 1000);
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** ADR-048: per-version dismissal — the badge hides until a NEWER release. */
  const dismissUpdateBadge = useCallback((): void => {
    try {
      setUpdateAvailable(prev => {
        if (prev) resilientSetItem('baraka_update_dismissed', prev.version);
        return null;
      });
    } catch { /* private mode */ }
    setUpdateAvailable(null);
  }, []);

  // P0 (AR2): shell-owned UI state — nav, settings deep-link, scale hardware,
  // fiscal posture. Lives here (outer) so the shell never subscribes to the
  // sale flow; SaleContext consumes these read-only via useSession.
  const [activeView, setActiveView] = useState<'pos' | 'products' | 'clients' | 'suppliers' | 'accounting' | 'reports' | 'license' | 'settings' | 'shifts' | 'returns' | 'sales'>('pos');
  // Deep-link channel: footer badge → settings view, 'data' tab (MAJ).
  const [settingsTabRequest, setSettingsTabRequest] = useState<string | null>(null);

  const [isHardwareScaleActive, setHardwareScaleActive] = useState(false);
  const [scaleWeightGrams, setScaleWeightGrams] = useState(1450);

  // Browser/localStorage lane is NEVER the fiscal authority (SQLite seq is).
  const [authority, setAuthority] = useState<AuthorityStatus>('PROVISIONAL');
  const isFiscalMode = authority === 'FISCAL_SQLITE';

  // Gate-02 TASK 1: probe native shell / loopback once on mount.
  useEffect(() => {
    let alive = true;
    probeFiscalAuthority().then(s => {
      if (alive) setAuthority(s);
    }).catch(() => {});
    // Boot version-shift audit: the updater can replace the binary without
    // the app's update flow running (silent auto-install) — then no
    // `update.install` row would ever exist. Any shift gets traced once.
    // Footprint check (any other baraka_ key) distinguishes a true fresh
    // install from an upgrade whose build predates this key (one-time
    // catch-up: lastSeen unknown, audited as `pre-1.4.2 → current`).
    try {
      const last = localStorage.getItem(STORAGE_KEYS.LAST_SEEN_VERSION);
      let knownInstall = false;
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i) || '';
          if (k.startsWith('baraka_') && k !== STORAGE_KEYS.LAST_SEEN_VERSION) { knownInstall = true; break; }
        }
      } catch { /* treat as fresh */ }
      const shift = detectVersionShift(last, APP_VERSION, knownInstall);
      if (shift === 'upgraded' || shift === 'downgraded') {
        const origin = last ?? (knownInstall ? 'pre-1.4.2' : '?');
        void auditSessionEvent('system', 'update.install', `${origin} → ${APP_VERSION} (${shift}, silent/boot-detected)`);
      }
      resilientSetItem(STORAGE_KEYS.LAST_SEEN_VERSION, APP_VERSION);
    } catch { /* private mode */ }
    return () => { alive = false; };
  }, []);

  // Gate-03 TASK 3: trial badge data. Session owns the license gate but NOT
  // the sales state (inner SaleContext) — the completed count is re-read from
  // the same persisted cache the sale flow writes, refreshed on every commit
  // event + window focus. ADR-002-MKT: licenseRev re-fires the snapshot after
  // SQLite-mirror restore.
  const [licenseRev, setLicenseRev] = useState(0);
  const [salesTick, setSalesTick] = useState(0);
  useEffect(() => {
    const bump = (): void => setSalesTick(t => t + 1);
    window.addEventListener('baraka:sales-changed', bump);
    window.addEventListener('focus', bump);
    return () => {
      window.removeEventListener('baraka:sales-changed', bump);
      window.removeEventListener('focus', bump);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (localStorage.getItem('baraka_license_v1')) return;
        const hwid = computeHwid(collectBrowserFingerprint(getOrCreateMachineSeed()));
        const rec = await restoreLicenseFromSqlite(hwid);
        if (!cancelled && rec) {
          saveStoredLicense(rec);
          setLicenseRev(r => r + 1);
        }
      } catch { /* offline lane */ }
    })();
    return () => { cancelled = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const licenseSnapshot = useMemo(() => {
    try {
      const raw = localStorage.getItem('baraka_license_v1');
      if (raw && (JSON.parse(raw) as { status?: string }).status === 'ACTIVATED') {
        return { activated: true, sales: Number.POSITIVE_INFINITY, days: Number.POSITIVE_INFINITY };
      }
    } catch { /* fall through to trial */ }
    const completed = readCompletedSalesCount();
    let days = 14;
    try {
      const inst = parseInt(localStorage.getItem('baraka_installed_at') ?? '', 10);
      if (Number.isFinite(inst)) days = Math.max(0, 14 - Math.floor((Date.now() - inst) / 86400000));
    } catch { /* keep default */ }
    return { activated: false, sales: Math.max(0, 50 - completed), days };
  }, [salesTick, licenseRev]);

  /** ADR-002-MKT: trial checkout lockout — BOTH budgets exhausted, no license. */
  // L1 + drift-lock (owner decision, v1.4.5): a forged ACTIVATED record is
  // treated as expired the moment re-verification fails (trust-on-read is
  // over) — AND a genuine key on another machine locks the till until
  // re-activation. Only legacy records WITHOUT an activation HWID stay
  // grandfathered (warning-only) — see licenseDrift.
  const [licenseBroken, setLicenseBroken] = useState(false);
  const [licenseDrift, setLicenseDrift] = useState(false);
  const [licenseCryptoOk, setLicenseCryptoOk] = useState(true);
  const [licenseMaxVerWarning, setLicenseMaxVerWarning] = useState<string | null>(null);
  // ADR-050 P4: monotonic ratchet (W3) — a clock rolled back >1h is tamper.
  const [licenseTampered, setLicenseTampered] = useState(false);
  useEffect(() => {
    try {
      const k = 'baraka_last_seen_ms';
      const now = Date.now();
      const last = parseInt(localStorage.getItem(k) ?? '', 10);
      if (Number.isFinite(last) && last > 0 && now < last - 3600000) {
        setLicenseTampered(true);
      } else {
        // ADR-054: a forward jump >36h skips fiscal days — audit it loudly
        // (the fiscal day is built on this clock). Non-blocking: the lane
        // stays the truth and the verifier heals the cache regardless.
        if (Number.isFinite(last) && last > 0 && now - last > 36 * 3600000) {
          console.warn(`[ledger] clock jumped forward ~${Math.round((now - last) / 3600000)}h — verify Z days`);
          void auditSessionEvent('system', 'clock.jump', `clock.jump +${Math.round((now - last) / 3600000)}h`);
        }
        localStorage.setItem(k, String(Math.max(now, Number.isFinite(last) && last > 0 ? last : 0)));
      }
    } catch { /* private mode: no ratchet */ }
  }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rec = loadStoredLicense();
        if (!rec || rec.status !== 'ACTIVATED') return;
        // ADR-050 P1: meta-anchored seed + native facts when available.
        // legacyHwid = the pre-native formula: a genuine key issued against
        // it migrates with a warning, never a lock (no-brick upgrade).
        const seed = await ensureMachineSeed();
        const facts = await collectMachineFacts();
        const currentHwid = computeHwid(facts ? nativeParts(facts, seed) : collectBrowserFingerprint(seed));
        const legacyHwid = computeHwid(collectBrowserFingerprint(seed));
        const a = await assessStoredLicense(rec, currentHwid, validateAnyLicense,
          legacyHwid !== currentHwid ? [legacyHwid] : [], APP_VERSION);
        if (cancelled) return;
        setLicenseDrift(a.drift);
        setLicenseCryptoOk(a.cryptoOk);
        // M-L1: ceiling breach is disclosed, never locking (activation-time hard check lives in the License view).
        setLicenseMaxVerWarning(a.maxVerBreached ?? null);
        // Enforce only when the activation HWID is known: a signature that
        // fails against its OWN hwid is forged or corrupted — never genuine —
        // and a genuine key on another machine must re-activate here.
        // Migrated keys (legacy formula) warn only — staff re-issues later.
        if (rec.hwid?.trim() && (!a.cryptoOk || (a.drift && !a.migrated))) setLicenseBroken(true);
      } catch { /* offline lane: keep the trusted snapshot */ }
    })();
    return () => { cancelled = true; };
  }, [licenseRev]);
  const trialExhausted = !licenseSnapshot.activated
    && licenseSnapshot.sales <= 0
    && licenseSnapshot.days <= 0;
  // ADR-050 P4: 3-day grace after exhaustion (epoch + 14d trial + 3d grace).
  const graceActive = trialExhausted && !licenseTampered && Date.now() <= getInstallEpochMs() + 17 * 86400000;
  const isTrialExpired = licenseBroken || licenseTampered || (trialExhausted && !graceActive);
  const inGrace = !isTrialExpired && graceActive;
  // ADR-050 P2: publish the boot verdict for the native lane (no crypto
  // there — it enforces the published verdict + budgets + override).
  useEffect(() => {
    const reason = licenseTampered
      ? 'LICENSE_DENIED'
      : licenseBroken
        ? (licenseCryptoOk ? 'LICENSE_DENIED' : 'LICENSE_KEY_INVALID')
        : 'LICENSE_TRIAL_EXPIRED';
    publishLicenseGate(!isTrialExpired, isTrialExpired ? reason : undefined);
  }, [isTrialExpired, licenseBroken, licenseCryptoOk, licenseTampered]);

  // Field-audit L-AK2: activation saves a new record mid-session — re-run the
  // boot assessment + snapshot immediately so the lane gate republishes
  // (previously only a full restart re-assessed, and a stale deny locked the till).
  const refreshLicense = useCallback((): void => {
    setLicenseBroken(false);
    setLicenseCryptoOk(true);
    setLicenseMaxVerWarning(null);
    setLicenseRev(r => r + 1);
  }, []);

  const requirePerm = useCallback((perm: 'expense.record' | 'worker.manage' | 'payroll.settle') => {
    const s = sessionRef.current;
    if (!s) throw new Error('[expense] login required');
    if (!can(s.role, perm)) throw new Error(`[${perm}] role ${s.role} not allowed`);
    touchSession();
    return s;
  }, [touchSession]);

  const value = useMemo<SessionContextType>(() => ({
    session,
    sessionLocked,
    lockNotice,
    sessionUsers,
    rotationNotice,
    dismissRotationNotice,
    lockSession,
    login,
    logout,
    unlockSession,
    changeOwnPin,
    refreshSessionUsers,
    language,
    theme,
    toggleLanguage,
    toggleTheme,
    updateAvailable,
    dismissUpdateBadge,
    activeView,
    setActiveView,
    settingsTabRequest,
    setSettingsTabRequest,
    isHardwareScaleActive,
    setHardwareScaleActive,
    scaleWeightGrams,
    setScaleWeightGrams,
    authority,
    isFiscalMode,
    licenseActivated: licenseSnapshot.activated,
    trialRemaining: { sales: licenseSnapshot.sales, days: licenseSnapshot.days },
    isTrialExpired, inGrace, licenseTampered, licenseBroken, licenseDrift, licenseCryptoOk, licenseMaxVerWarning,
    refreshLicense,
    sessionRef,
    touchSession,
    requirePerm,
    cashierStamp,
    auditFiscal,
  }), [
    session, sessionLocked, lockNotice, sessionUsers, rotationNotice,
    dismissRotationNotice, lockSession, login, logout, unlockSession,
    changeOwnPin, refreshSessionUsers, language, theme, toggleLanguage,
    toggleTheme, updateAvailable, dismissUpdateBadge, activeView,
    settingsTabRequest, isHardwareScaleActive, scaleWeightGrams, authority,
    isFiscalMode, licenseSnapshot, isTrialExpired, inGrace, licenseTampered,
    licenseBroken, licenseDrift, licenseCryptoOk, licenseMaxVerWarning, refreshLicense, touchSession,
    requirePerm, cashierStamp, auditFiscal,
  ]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
};

export function useSession(): SessionContextType {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within a <SessionProvider>');
  return ctx;
}
