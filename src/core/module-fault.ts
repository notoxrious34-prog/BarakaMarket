/**
 * P1 (EB1) — module-fault primitives. Pure logic behind <ModuleBoundary/>:
 * per-module fault records (sessionStorage, survives the retry click but not
 * the reboot) + the AR/FR fallback copy. No React here — unit-testable.
 */

/** Storage slot for a module's last fault (retry-scoped, not reboot-scoped). */
export function faultStorageKey(module: string): string {
  return `baraka_module_fault_${module}`;
}

/** Persist a module fault (best-effort — the fallback screen is the record). */
export function recordModuleFault(module: string, detail: string): void {
  try {
    sessionStorage.setItem(faultStorageKey(module), `${new Date().toISOString()} ${detail}`.slice(0, 2000));
  } catch { /* storage may be unavailable */ }
}

/** Read (and keep) a module's last fault, or null. */
export function readModuleFault(module: string): string | null {
  try {
    return sessionStorage.getItem(faultStorageKey(module));
  } catch {
    return null;
  }
}

/** Clear a module's fault record (retry / return-to-till). */
export function clearModuleFault(module: string): void {
  try {
    sessionStorage.removeItem(faultStorageKey(module));
  } catch { /* noop */ }
}

export interface ModuleFallbackCopy {
  title: string;
  sub: string;
  retry: string;
  home: string;
}

/** Compact fallback copy — full sentences in both languages, never a code. */
export function moduleFallbackCopy(lang: 'ar' | 'fr'): ModuleFallbackCopy {
  return lang === 'ar'
    ? {
        title: 'تعطلت هذه الوحدة مؤقتًا',
        sub: 'بياناتك محفوظة — لا شيء ضاع من الدفتر.',
        retry: 'إعادة المحاولة',
        home: 'عودة للكاشير',
      }
    : {
        title: 'Ce module est temporairement indisponible',
        sub: 'Vos données sont sauves — rien n’est perdu.',
        retry: 'Réessayer',
        home: 'Retour caisse',
      };
}
