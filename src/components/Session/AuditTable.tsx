import React from 'react';
import type { AuditListRow } from '../../core/session-authority';
import { formatAuditTs, auditActionMeta, auditEntityLabel, AUDIT_TONE_CLASSES } from '../../core/audit-display';

interface AuditTableProps {
  rows: AuditListRow[] | null;
  lang: 'ar' | 'fr';
  /** Timeline scrolls (sticky head); the short audit log does not. */
  scrollable?: boolean;
}

/**
 * P1 (AU1) — shared journal table for the audit + timeline views. Headers in
 * the operator language, timestamps in ar-DZ/fr-FR (Algiers day), actions as
 * tone badges, empty entities as '—'. Logical CSS props only (no physical
 * pr-/text-left) so RTL mirrors for free; numbers keep tabular-nums.
 */
export const AuditTable: React.FC<AuditTableProps> = ({ rows, lang, scrollable = false }) => {
  const ar = lang === 'ar';
  const H = {
    ts: ar ? 'التاريخ' : 'Date/heure',
    actor: ar ? 'الفاعل' : 'Acteur',
    action: ar ? 'الحدث' : 'Action',
    entity: ar ? 'الكيان' : 'Entité',
    detail: ar ? 'التفاصيل' : 'Détail',
    loading: ar ? 'جارٍ التحميل…' : 'Chargement…',
    empty: ar ? 'لا أحداث مطابقة.' : 'Aucun événement.',
  };

  if (rows === null) {
    return <p className="text-sm text-slate-500">{H.loading}</p>;
  }
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">{H.empty}</p>;
  }

  const headCls = scrollable ? 'sticky top-0 bg-[#0e141f]' : undefined;
  return (
    <div className={scrollable ? 'overflow-x-auto max-h-[420px] overflow-y-auto' : 'overflow-x-auto'}>
      <table className="w-full text-xs">
        <thead className={headCls}>
          <tr className="text-slate-500 text-start border-b border-slate-800">
            <th className="py-1 pe-2 font-semibold">{H.ts}</th>
            <th className="py-1 pe-2 font-semibold">{H.actor}</th>
            <th className="py-1 pe-2 font-semibold">{H.action}</th>
            <th className="py-1 pe-2 font-semibold">{H.entity}</th>
            <th className="py-1 font-semibold">{H.detail}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const meta = auditActionMeta(r.action);
            return (
              <tr key={r.id} className="border-b border-slate-800/50 text-slate-300">
                <td className="py-1 pe-2 whitespace-nowrap text-slate-400 tabular-nums">
                  {/* ADR-057: machine values (time/date) stay LTR inside RTL cells. */}
                  <bdi dir="ltr">{formatAuditTs(r.ts, lang)}</bdi>
                </td>
                <td className="py-1 pe-2 font-medium">{r.actor}</td>
                <td className="py-1 pe-2">
                  <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${AUDIT_TONE_CLASSES[meta.tone]}`}>
                    {ar ? meta.labelAr : meta.labelFr}
                  </span>
                </td>
                <td className="py-1 pe-2 text-slate-400">
                  <bdi dir="ltr">{auditEntityLabel(r.entity, r.entity_id)}</bdi>
                </td>
                <td className="py-1 text-slate-400">{r.detail || '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
