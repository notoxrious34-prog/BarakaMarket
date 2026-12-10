import React, { useEffect, useMemo, useState } from 'react';
import { useSession } from '../../context/SessionContext';
import { can } from '../../core/rbac';
import { listAuditEvents, type AuditListRow } from '../../core/session-authority';
import { buildAuditCsv, auditCsvFilename, downloadTextFile } from '../../core/csv-exporter';
import { Download } from 'lucide-react';
import { AuditTable } from './AuditTable';

/**
 * T8 (ADR-031) — security audit trail, manager+. Self-gating. Read-only:
 * rows are written by the DAL (login/lockout/user changes) and the session
 * bridge (logout/lock/unlock), never edited here.
 * P1 (AU1): localized table (AuditTable) + action filter + search + CSV.
 */
export const AuditLogView: React.FC = () => {
  // P0 (AR2): session-only subscription — the shell never follows the sale flow.
  const { language, session } = useSession();
  const ar = language === 'ar';
  const [rows, setRows] = useState<AuditListRow[] | null>(null);
  const [action, setAction] = useState<string>('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let alive = true;
    void listAuditEvents(100).then(r => { if (alive) setRows(r); });
    return () => { alive = false; };
  }, []);

  const actions = useMemo(() => {
    const s = new Set<string>();
    for (const r of rows ?? []) s.add(r.action);
    return [...s].sort();
  }, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (rows ?? []).filter(r => {
      if (action && r.action !== action) return false;
      if (!q) return true;
      return [r.ts, r.actor, r.action, r.entity, r.entity_id, r.detail]
        .join(' ').toLowerCase().includes(q);
    });
  }, [rows, action, query]);

  if (!session || !can(session.role, 'audit.view')) return null;

  const exportCsv = () => {
    // Machine handoff: `;`+BOM byte-contract unchanged (csv-exporter); the
    // human-readable layer (labels/dates) lives in the views, not the file.
    downloadTextFile(auditCsvFilename('audit'), buildAuditCsv(filtered));
  };

  return (
    <div className="rounded-2xl border border-slate-700/60 bg-[#0e141f] p-4">
      <div className="mb-3 flex items-center justify-between gap-2 flex-wrap">
        <h2 className="font-bold text-amber-300">{ar ? 'سجل التدقيق الأمني (آخر 100)' : 'Journal d’audit (100 derniers)'}</h2>
        <button
          type="button"
          onClick={exportCsv}
          disabled={filtered.length === 0}
          className="flex items-center gap-1.5 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold px-3 py-1.5"
        >
          <Download className="w-3.5 h-3.5" />
          {ar ? `تصدير CSV (${filtered.length})` : `Exporter CSV (${filtered.length})`}
        </button>
      </div>
      <div className="mb-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
        <select
          value={action}
          onChange={e => setAction(e.target.value)}
          aria-label={ar ? 'تصفية حسب الحدث' : 'Filtrer par action'}
          className="rounded-lg bg-[#0b0f17] border border-slate-700 px-2 py-1.5 text-sm outline-none focus:border-amber-400/60"
        >
          <option value="">{ar ? 'كل الأحداث' : 'Toutes les actions'}</option>
          {actions.map(a => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        <input
          value={query}
          onChange={e => setQuery(e.target.value.slice(0, 80))}
          placeholder={ar ? 'بحث في السجل…' : 'Rechercher…'}
          aria-label={ar ? 'بحث في السجل' : 'Rechercher dans le journal'}
          className="rounded-lg bg-[#0b0f17] border border-slate-700 px-2 py-1.5 text-sm outline-none focus:border-amber-400/60 placeholder:text-slate-600"
        />
      </div>
      <AuditTable rows={rows === null ? null : filtered} lang={language} />
    </div>
  );
};
