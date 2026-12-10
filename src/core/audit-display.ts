/**
 * P1 (AU1) — audit display helpers. The journal stores raw ISO timestamps and
 * machine action codes; everything human-facing is derived here so the audit
 * + timeline views stay in the operator's language (AR full, FR fallback).
 * Timestamps use the fiscal day zone (Africa/Algiers), never UTC text.
 * Badge tones are white-on-fill pairs (≥4.5:1 on both themes).
 */

export type AuditTone = 'money' | 'danger' | 'warn' | 'info' | 'muted';

/** Tailwind badge classes for an audit tone (solid fill + white ink, both themes). */
export const AUDIT_TONE_CLASSES: Record<AuditTone, string> = {
  money: 'bg-emerald-700 text-white',
  danger: 'bg-rose-700 text-white',
  warn: 'bg-amber-600 text-white',
  info: 'bg-sky-700 text-white',
  muted: 'bg-slate-500 text-white',
};

/** Render an ISO timestamp in the operator locale (Algiers day). Garbage passes through raw. */
export function formatAuditTs(ts: string, lang: 'ar' | 'fr'): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
      timeZone: 'Africa/Algiers',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return ts;
  }
}

interface ActionMeta {
  labelAr: string;
  labelFr: string;
  tone: AuditTone;
}

const KNOWN: Record<string, ActionMeta> = {
  'login': { labelAr: 'دخول', labelFr: 'Connexion', tone: 'info' },
  'logout': { labelAr: 'خروج', labelFr: 'Déconnexion', tone: 'muted' },
  'session.lock': { labelAr: 'قفل الجلسة', labelFr: 'Verrouillage session', tone: 'warn' },
  'session.unlock': { labelAr: 'فتح الجلسة', labelFr: 'Déverrouillage session', tone: 'info' },
  'pin.change': { labelAr: 'تغيير الرمز', labelFr: 'Changement de code', tone: 'warn' },
  'pin.create': { labelAr: 'إنشاء رمز', labelFr: 'Création de code', tone: 'info' },
  'pin.assign': { labelAr: 'تعيين رمز', labelFr: 'Attribution de code', tone: 'info' },
  'pin.unpin': { labelAr: 'فك تثبيت', labelFr: 'Désépinglage', tone: 'muted' },
  'sale.commit': { labelAr: 'بيع مؤكد', labelFr: 'Vente confirmée', tone: 'money' },
  'sale.adopt': { labelAr: 'استدراك بيع', labelFr: 'Vente adoptée', tone: 'money' },
  'sale.void': { labelAr: 'إلغاء بيع', labelFr: 'Vente annulée', tone: 'danger' },
  'settlement.commit': { labelAr: 'تحصيل دين', labelFr: 'Encaissement créance', tone: 'money' },
  'supplier.pay': { labelAr: 'دفع مورّد', labelFr: 'Paiement fournisseur', tone: 'money' },
  'expense.add': { labelAr: 'مصروف', labelFr: 'Dépense', tone: 'warn' },
  'advance.add': { labelAr: 'سلفة', labelFr: 'Avance', tone: 'warn' },
  'salary.settle': { labelAr: 'تسوية راتب', labelFr: 'Paie réglée', tone: 'money' },
  'ledger.heal': { labelAr: 'إصلاح الدفتر', labelFr: 'Réparation registre', tone: 'info' },
  'profile.change': { labelAr: 'تعديل بيانات', labelFr: 'Modification données', tone: 'info' },
  'license.activate': { labelAr: 'تفعيل الترخيص', labelFr: 'Activation licence', tone: 'info' },
  'license.unlock': { labelAr: 'فتح الترخيص', labelFr: 'Déverrouillage licence', tone: 'warn' },
  'license.override': { labelAr: 'تجاوز الترخيص', labelFr: 'Dérogation licence', tone: 'danger' },
  'update.install': { labelAr: 'تثبيت تحديث', labelFr: 'Installation mise à jour', tone: 'info' },
  'update.check': { labelAr: 'فحص تحديث', labelFr: 'Vérification mise à jour', tone: 'muted' },
  'stock.import': { labelAr: 'استيراد مخزون', labelFr: 'Import stock', tone: 'info' },
  'stock.export': { labelAr: 'تصدير مخزون', labelFr: 'Export stock', tone: 'info' },
  'clock.jump': { labelAr: 'قفزة الساعة', labelFr: "Saut d'horloge", tone: 'danger' },
  'login.ok': { labelAr: 'دخول ناجح', labelFr: 'Connexion réussie', tone: 'info' },
  'login.fail': { labelAr: 'دخول مرفوض', labelFr: 'Connexion refusée', tone: 'danger' },
  'login.locked': { labelAr: 'حساب موقوف مؤقتًا', labelFr: 'Compte verrouillé', tone: 'danger' },
  'user.create': { labelAr: 'إنشاء مستخدم', labelFr: 'Création utilisateur', tone: 'info' },
  'user.deactivate': { labelAr: 'تعطيل مستخدم', labelFr: 'Désactivation utilisateur', tone: 'warn' },
  'pin.reset': { labelAr: 'إعادة ضبط رمز', labelFr: 'Réinitialisation code', tone: 'warn' },
  'users.rotation_config': { labelAr: 'إعداد تناوب الرموز', labelFr: 'Configuration rotation codes', tone: 'info' },
  'backup.create': { labelAr: 'نسخة احتياطية', labelFr: 'Sauvegarde créée', tone: 'info' },
  'factory_reset': { labelAr: 'تصفير المصنع', labelFr: 'Réinitialisation usine', tone: 'danger' },
  'claim.create': { labelAr: 'تسجيل إرجاع', labelFr: 'Retour enregistré', tone: 'warn' },
  'claim.settle': { labelAr: 'تسوية إرجاع', labelFr: 'Retour réglé', tone: 'money' },
  'return.create': { labelAr: 'إنشاء مرتجع', labelFr: 'Création retour', tone: 'warn' },
  'return.approve': { labelAr: 'اعتماد مرتجع', labelFr: 'Retour approuvé', tone: 'money' },
  'return.reject': { labelAr: 'رفض مرتجع', labelFr: 'Retour refusé', tone: 'danger' },
  'sale.negative': { labelAr: 'بيع بعجز', labelFr: 'Vente négative', tone: 'danger' },
  'sale.duplicata': { labelAr: 'نسخة فاتورة', labelFr: 'Duplicata facture', tone: 'info' },
  'z.close': { labelAr: 'إغلاق يومي Z', labelFr: 'Clôture Z', tone: 'money' },
  'owner.confirm': { labelAr: 'موافقة المالك', labelFr: 'Confirmation propriétaire', tone: 'warn' },
  'unlock': { labelAr: 'فتح قفل', labelFr: 'Déverrouillage', tone: 'info' },
  'verify': { labelAr: 'تحقق', labelFr: 'Vérification', tone: 'muted' },
  'revoke': { labelAr: 'إبطال ترخيص', labelFr: 'Révocation licence', tone: 'danger' },
  'transfer': { labelAr: 'نقل ترخيص', labelFr: 'Transfert licence', tone: 'info' },
  'generate': { labelAr: 'توليد مفتاح', labelFr: 'Génération clé', tone: 'info' },
};

/** Localize a journal action code. Unknown codes fall back to the raw code — never blank. */
export function auditActionMeta(action: string): ActionMeta {
  return KNOWN[action] ?? { labelAr: action, labelFr: action, tone: 'muted' };
}

/** Entity cell text — an em-dash placeholder instead of a blank cell. */
export function auditEntityLabel(entity: string | null, entity_id: string | number | null): string {
  if (!entity) return '—';
  return entity_id === null || entity_id === undefined || entity_id === '' ? entity : `${entity}:${entity_id}`;
}
