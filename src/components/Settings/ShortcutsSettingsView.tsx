import React, { useCallback, useEffect, useState } from 'react';
import { useSession } from '../../context/SessionContext';
import {
  DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, describeKey, effectiveCombos,
  resetShortcuts, setShortcut, crossModeUsage, type ShortcutAction,
} from '../../core/shortcuts';
import { Keyboard, RotateCcw } from 'lucide-react';

const LABELS: Record<ShortcutAction, { ar: string; fr: string }> = {
  'pos.search': { ar: 'بحث/باركود', fr: 'Recherche' },
  'pos.qty': { ar: 'الكمية', fr: 'Quantité' },
  'pos.discount': { ar: 'التخفيض', fr: 'Remise' },
  'pos.hold': { ar: 'تعليق السلة', fr: 'Suspendre' },
  'pos.recall': { ar: 'استرجاع', fr: 'Rappeler' },
  'pos.scale': { ar: 'الميزان', fr: 'Balance' },
  'pos.filter': { ar: 'فلترة', fr: 'Filtre' },
  'pos.rapide': { ar: '⚡ منتج سريع', fr: '⚡ Rapide' },
  'pos.credit': { ar: 'كريدي', fr: 'Crédit' },
  'pos.settle': { ar: 'التسوية', fr: 'Encaisser' },
  'pos.checkout': { ar: 'الدفع السريع', fr: 'Checkout' },
  'pos.lock': { ar: 'القفل', fr: 'Verrou' },
  'pay.exact': { ar: 'المبلغ بالضبط', fr: 'Exact' },
  'pay.1000': { ar: '1000 دج', fr: '1000 DA' },
  'pay.2000': { ar: '2000 دج', fr: '2000 DA' },
  'pay.5000': { ar: '5000 دج', fr: '5000 DA' },
};

/**
 * C5: remap UI — click a row, press the new key, conflicts refused inline.
 * Overrides persist in localStorage and survive reload (guard-tested).
 * P2: scope badges (POS vs cockpit lanes), Escape cancels recording,
 * structural keys refused with their own message, cross-mode twins get a
 * soft allow-note, and reset is a two-step confirm (no one-click wipe).
 */
export const ShortcutsSettingsView: React.FC = () => {
  // P0 (AR2): session-only subscription — settings never follow the sale flow.
  const { language } = useSession();
  const isAr = language === 'ar';
  const [combos, setCombos] = useState(() => effectiveCombos(localStorage));
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [msg, setMsg] = useState('');
  const [msgTone, setMsgTone] = useState<'error' | 'note'>('error');
  const [armReset, setArmReset] = useState(false);

  const refresh = useCallback(() => setCombos(effectiveCombos(localStorage)), []);

  // Two-step reset: first click arms, second confirms; auto-disarms in 4s.
  useEffect(() => {
    if (!armReset) return;
    const t = setTimeout(() => setArmReset(false), 4000);
    return () => clearTimeout(t);
  }, [armReset]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation();
      // Escape cancels the recording — it is a structural cockpit key and
      // can never be recorded (core refuses it; the UI never even tries).
      if (e.key === 'Escape') {
        setRecording(null);
        setMsg('');
        return;
      }
      const combo = describeKey(e);
      const r = setShortcut(localStorage, recording, combo);
      if (r.ok) {
        const twin = crossModeUsage(localStorage, recording, combo);
        if (twin) {
          setMsgTone('note');
          setMsg(isAr
            ? `ملاحظة: ${combo} مستعمل أيضًا في ${LABELS[twin][isAr ? 'ar' : 'fr']} (وضع مختلف — مسموح).`
            : `Note : ${combo} aussi utilisé par ${LABELS[twin].fr} (mode différent — autorisé).`);
        } else {
          setMsg('');
        }
      } else if (r.structural) {
        setMsgTone('error');
        setMsg(isAr
          ? `مرفوض: ${combo} مفتاح هيكلي محجوز للقشرة (إغلاق النوافذ/الأرقام) — لا يمكن تخصيصه.`
          : `Refusé : ${combo} est une touche structurelle du shell — non assignable.`);
      } else {
        setMsgTone('error');
        setMsg(isAr ? `مرفوض: ${combo} مستعمل لـ ${LABELS[r.conflict].ar}` : `Refusé : ${combo} déjà pris par ${LABELS[r.conflict].fr}`);
      }
      setRecording(null);
      refresh();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, refresh, isAr]);

  const confirmReset = () => {
    resetShortcuts(localStorage);
    refresh();
    setArmReset(false);
    setMsgTone('note');
    setMsg(isAr ? 'أُعيدت الافتراضيات' : 'Défauts restaurés');
  };

  return (
    <div className="bg-[#111722] border border-[#1e293b] rounded-2xl p-5 space-y-3">
      <h3 className="text-sm font-bold text-white flex items-center gap-2">
        <Keyboard className="w-4 h-4 text-amber-400" />
        <span>{isAr ? 'تخصيص اختصارات لوحة المفاتيح' : 'Raccourcis clavier personnalisés'}</span>
      </h3>
      <p className="text-[11px] text-slate-400">
        {isAr
          ? 'انقر على زر ثم اضغط المفتاح الجديد (Escape للإلغاء). المفاتيح الهيكلية (Enter/Escape/Tab) ثابتة. التعارض داخل نفس الوضع مرفوض، والتوأمة بين الوضعين مسموحة بملاحظة.'
          : 'Cliquez puis pressez la nouvelle touche (Échap pour annuler). Enter/Échap/Tab restent fixes. Conflit intra-mode refusé, doublon inter-mode autorisé avec note.'}
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
        {SHORTCUT_ACTIONS.map(a => {
          const isDefault = DEFAULT_SHORTCUTS[a].includes(combos[a][0]);
          const scope = a.startsWith('pay.') ? 'pay' : 'pos';
          return (
            <button
              key={a}
              onClick={() => { setRecording(a); setMsg(''); }}
              className={`flex items-center justify-between px-3 py-1.5 rounded-xl border text-xs cursor-pointer transition-colors ${recording === a ? 'border-amber-400 bg-amber-500/10 text-amber-200' : 'border-[#2b3a4f] bg-[#162030] text-slate-200 hover:border-slate-500'}`}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                {/* P2: scope badge — which lane owns this binding. */}
                <span className={`shrink-0 rounded px-1.5 py-px text-[10px] font-bold ${scope === 'pay' ? 'bg-sky-700 text-white' : 'bg-teal-700 text-white'}`}>
                  {scope === 'pay' ? (isAr ? 'الدفع' : 'Paye') : 'POS'}
                </span>
                <span className="truncate">{isAr ? LABELS[a].ar : LABELS[a].fr} <span className="text-slate-500 font-mono text-[10px]">{a}</span></span>
              </span>
              <span className={`shrink-0 font-mono font-bold px-2 py-0.5 rounded ${isDefault ? 'bg-[#0b0f17] text-slate-300' : 'bg-emerald-950 text-emerald-300'}`}>
                {recording === a ? '…' : combos[a][0] === ' ' ? 'Space' : combos[a][0]}
              </span>
            </button>
          );
        })}
      </div>
      {msg && <p data-testid="shortcut-msg" className={`text-xs ${msgTone === 'error' ? 'text-rose-300' : 'text-amber-300'}`}>{msg}</p>}
      <button
        onClick={() => { if (armReset) confirmReset(); else setArmReset(true); }}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${armReset ? 'bg-rose-950 border-rose-700 text-rose-200' : 'bg-[#162030] border-[#2b3a4f] text-slate-300 hover:text-white'}`}
      >
        <RotateCcw className="w-3.5 h-3.5" />
        {armReset
          ? (isAr ? 'تأكيد: استعادة الافتراضيات؟' : 'Confirmer : restaurer les défauts ?')
          : (isAr ? 'استعادة الافتراضيات' : 'Restaurer défauts')}
      </button>
    </div>
  );
};
