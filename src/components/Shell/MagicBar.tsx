import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../../context/SessionContext';
import { searchMagicBar, type MagicAction } from '../../core/magic-bar';
import { effectiveCombos } from '../../core/shortcuts';
import { can, type Permission } from '../../core/rbac';
import { Command, CornerDownLeft } from 'lucide-react';

interface Entry extends MagicAction {
  kind: 'view' | 'settings-tab' | 'pos-key';
  view?: 'pos' | 'products' | 'suppliers' | 'clients' | 'accounting' | 'reports' | 'shifts' | 'license' | 'settings' | 'returns' | 'sales';
  perm: Permission;
  tab?: string;
  shortcutAction?: string;
  hintAr: string;
  hintFr: string;
}

const REGISTRY: Entry[] = [
  { id: 'go.pos', kind: 'view', view: 'pos', perm: 'sell', ar: 'الكاشير', fr: 'Caisse', keywords: ['pos', 'caisse', 'بيع', 'صندوق'], hintAr: 'نقطة البيع', hintFr: 'Vue' },
  { id: 'go.products', kind: 'view', view: 'products', perm: 'products.edit', ar: 'المخزون', fr: 'Stock', keywords: ['stock', 'مخزون', 'produits', 'منتجات'], hintAr: 'المخزون والمنتجات', hintFr: 'Vue' },
  { id: 'go.suppliers', kind: 'view', view: 'suppliers', perm: 'products.edit', ar: 'الموردون', fr: 'Fournisseurs', keywords: ['fournisseurs', 'مورد', 'achats', 'مشتريات'], hintAr: 'الموردون والمشتريات', hintFr: 'Vue' },
  { id: 'go.clients', kind: 'view', view: 'clients', perm: 'settle', ar: 'الديون', fr: 'Dettes', keywords: ['dettes', 'ديون', 'كريدي', 'carnet'], hintAr: 'دفتر الديون', hintFr: 'Vue' },
  { id: 'go.returns', kind: 'view', view: 'returns', perm: 'returns.create', ar: 'الإرجاع', fr: 'Retours', keywords: ['retours', 'ارجاع', 'return'], hintAr: 'إرجاع سلعة', hintFr: 'Vue' },
  { id: 'go.sales', kind: 'view', view: 'sales', perm: 'sell', ar: 'المبيعات', fr: 'Ventes', keywords: ['ventes', 'مبيعات', 'registre', 'دفتر'], hintAr: 'دفتر المبيعات', hintFr: 'Vue' },
  { id: 'go.accounting', kind: 'view', view: 'accounting', perm: 'accounting.view', ar: 'المحاسبة', fr: 'Compta', keywords: ['compta', 'محاسبه', 'scf'], hintAr: 'الربط المحاسبي', hintFr: 'Vue' },
  { id: 'go.reports', kind: 'view', view: 'reports', perm: 'accounting.view', ar: 'تقرير Z', fr: 'Rapport Z', keywords: ['z', 'rapport', 'تقرير', 'يومي'], hintAr: 'تقرير Z اليومي', hintFr: 'Vue' },
  { id: 'go.shifts', kind: 'view', view: 'shifts', perm: 'z.close', ar: 'إغلاق الصندوق', fr: 'Clôture', keywords: ['cloture', 'اغلاق', 'shift', 'وردية'], hintAr: 'الورديات والإغلاق', hintFr: 'Vue' },
  { id: 'go.settings', kind: 'view', view: 'settings', perm: 'settings.edit', ar: 'الإعدادات', fr: 'Paramètres', keywords: ['settings', 'اعدادات', 'config'], hintAr: 'الإعدادات', hintFr: 'Vue' },
  { id: 'go.license', kind: 'view', view: 'license', perm: 'settings.edit', ar: 'الرخصة', fr: 'Licence', keywords: ['licence', 'رخصه', 'activation', 'تفعيل'], hintAr: 'تفعيل المحل', hintFr: 'Vue' },
  { id: 'tab.shortcuts', kind: 'settings-tab', view: 'settings', tab: 'shortcuts', perm: 'settings.edit', ar: 'اختصارات لوحة المفاتيح', fr: 'Raccourcis clavier', keywords: ['raccourcis', 'اختصارات', 'keyboard'], hintAr: 'تبويب الإعدادات', hintFr: 'Onglet' },
  { id: 'tab.audit', kind: 'settings-tab', view: 'settings', tab: 'audit', perm: 'audit.view', ar: 'سجل التدقيق', fr: "Journal d'audit", keywords: ['audit', 'تدقيق', 'journal'], hintAr: 'تبويب الإعدادات', hintFr: 'Onglet' },
  { id: 'tab.users', kind: 'settings-tab', view: 'settings', tab: 'users', perm: 'settings.edit', ar: 'المستخدمون', fr: 'Utilisateurs', keywords: ['users', 'مستخدمون', 'utilisateurs'], hintAr: 'تبويب الإعدادات', hintFr: 'Onglet' },
  { id: 'pos.search', kind: 'pos-key', perm: 'sell', ar: 'بحث/باركود في الكاشير', fr: 'Recherche caisse', keywords: ['search', 'بحث', 'باركود', 'recherche'], shortcutAction: 'pos.search', hintAr: 'أمر كاشير', hintFr: 'Caisse' },
  { id: 'pos.hold', kind: 'pos-key', perm: 'sell', ar: 'تعليق السلة', fr: 'Suspendre', keywords: ['hold', 'تعليق', 'suspendre'], shortcutAction: 'pos.hold', hintAr: 'أمر كاشير', hintFr: 'Caisse' },
  { id: 'pos.recall', kind: 'pos-key', perm: 'sell', ar: 'استرجاع معلقة', fr: 'Rappeler', keywords: ['recall', 'استرجاع', 'rappeler'], shortcutAction: 'pos.recall', hintAr: 'أمر كاشير', hintFr: 'Caisse' },
  { id: 'pos.settle', kind: 'pos-key', perm: 'sell', ar: 'التسوية والدفع', fr: 'Encaisser', keywords: ['settle', 'تسويه', 'دفع', 'encaisser'], shortcutAction: 'pos.settle', hintAr: 'أمر كاشير', hintFr: 'Caisse' },
  { id: 'pos.lock', kind: 'pos-key', perm: 'sell', ar: 'قفل الجلسة', fr: 'Verrouiller', keywords: ['lock', 'قفل', 'verrou'], shortcutAction: 'pos.lock', hintAr: 'أمر كاشير', hintFr: 'Caisse' },
];

/**
 * P3-MN: the magic bar — Ctrl/Cmd+K fuzzy finder over shop actions.
 * RBAC-filtered like the navbar (cashiers never see admin jumps); POS
 * orders dispatch through the live shortcut registry so user remaps are
 * honored (synthetic keydown on window, caught by the POS capture layers).
 */
export const MagicBar: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  // P0 (AR2): session-only subscription — the bar never follows the sale.
  const { language, session, setActiveView, setSettingsTabRequest } = useSession();
  const isAr = language === 'ar';
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const role = session?.role ?? 'cashier';
  const visible = useMemo(
    () => REGISTRY.filter(e => can(role, e.perm)),
    [role],
  );
  const results = useMemo(() => searchMagicBar(visible, q).slice(0, 9), [visible, q]);

  useEffect(() => {
    if (open) {
      setQ('');
      setCursor(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open ]);

  useEffect(() => setCursor(0), [q]);

  const run = (e: Entry) => {
    if (e.kind === 'view' && e.view) setActiveView(e.view);
    else if (e.kind === 'settings-tab' && e.view) {
      setActiveView(e.view);
      if (e.tab) setSettingsTabRequest(e.tab);
    } else if (e.kind === 'pos-key' && e.shortcutAction) {
      setActiveView('pos');
      // Dispatch through the live registry: the POS layers own their keys,
      // so user remaps are honored without the bar knowing any binding.
      let key: string | null = null;
      try {
        const list = (effectiveCombos(localStorage) as Record<string, string[]>)[e.shortcutAction];
        if (list && list.length) key = list[0];
      } catch { key = null; }
      if (key) {
        const parts = key.split('+');
        const main = parts[parts.length - 1];
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: main,
          ctrlKey: parts.includes('Ctrl'),
          altKey: parts.includes('Alt'),
          shiftKey: parts.includes('Shift'),
          bubbles: true,
          cancelable: true,
        }));
      }
    }
    onClose();
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-label={isAr ? 'الشريط السحري' : 'Barre magique'}
        dir={isAr ? 'rtl' : 'ltr'}
        className="w-[min(560px,92vw)] bg-white dark:bg-[#111722] border border-slate-200 dark:border-[#2b3a4f] rounded-2xl shadow-2xl overflow-hidden"
        onClick={ev => ev.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-[#1e293b]">
          <Command className="w-4 h-4 text-teal-700 dark:text-amber-400 shrink-0" />
          <input
            ref={inputRef}
            value={q}
            onChange={ev => setQ(ev.target.value)}
            onKeyDown={ev => {
              if (ev.key === 'ArrowDown') { ev.preventDefault(); setCursor(c => Math.min(c + 1, results.length - 1)); }
              else if (ev.key === 'ArrowUp') { ev.preventDefault(); setCursor(c => Math.max(c - 1, 0)); }
              else if (ev.key === 'Enter') { ev.preventDefault(); const hit = results[cursor]; if (hit) run(hit); }
              else if (ev.key === 'Escape') { ev.preventDefault(); onClose(); }
            }}
            placeholder={isAr ? 'اكتب أمرًا… (الكاشير، المخزون، تعليق، قفل)' : 'Tapez une action… (caisse, stock, suspendre)'}
            className="flex-1 bg-transparent outline-none text-sm text-slate-900 dark:text-white placeholder:text-slate-400"
          />
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#162030] text-slate-500">esc</kbd>
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1.5">
          {results.length === 0 && (
            <p className="px-3 py-4 text-xs text-slate-500 text-center">
              {isAr ? 'لا أمر مطابق — جرّب كلمة أخرى' : 'Aucune action — essayez un autre mot'}
            </p>
          )}
          {results.map((r, i) => (
            <button
              key={r.id}
              onClick={() => run(r)}
              onMouseEnter={() => setCursor(i)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm cursor-pointer ${i === cursor ? 'bg-teal-700/10 dark:bg-amber-500/10 text-slate-900 dark:text-white' : 'text-slate-700 dark:text-slate-300'}`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className={`shrink-0 rounded px-1.5 py-px text-[10px] font-bold ${r.kind === 'pos-key' ? 'bg-teal-700 text-white' : r.kind === 'settings-tab' ? 'bg-sky-700 text-white' : 'bg-slate-500/20 text-slate-600 dark:text-slate-300'}`}>
                  {r.kind === 'pos-key' ? (isAr ? 'كاشير' : 'Caisse') : r.kind === 'settings-tab' ? (isAr ? 'تبويب' : 'Onglet') : (isAr ? 'عرض' : 'Vue')}
                </span>
                <span className="truncate">{isAr ? r.ar : r.fr}</span>
              </span>
              <span className="shrink-0 flex items-center gap-1 text-[11px] text-slate-400">
                {isAr ? r.hintAr : r.hintFr}
                {i === cursor && <CornerDownLeft className="w-3.5 h-3.5" />}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
