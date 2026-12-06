/**
 * v1.9.5 — fatal shield. No ErrorBoundary existed: any render exception
 * blanked the whole till with zero evidence. This boundary converts a fatal
 * render crash into a photographable AR/FR screen (reload + copy details),
 * and installAsyncErrorPanel() surfaces async lane failures the same way
 * (small dismissible panel — no F12 needed on the shop machine).
 *
 * @module components/Shell/RootErrorBoundary
 */
import React from 'react';

interface BoundaryState {
  error: Error | null;
  info: string;
}

function persistFatal(label: string, message: string): void {
  try {
    sessionStorage.setItem('baraka_last_fatal', `${new Date().toISOString()} [${label}] ${message}`.slice(0, 2000));
  } catch { /* storage may be unavailable — the screen itself is the record */ }
}

export function lastFatal(): string | null {
  try {
    return sessionStorage.getItem('baraka_last_fatal');
  } catch {
    return null;
  }
}

export class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null, info: '' };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const detail = `${error.name}: ${error.message}\n${info.componentStack ?? ''}`.slice(0, 2000);
    persistFatal('render', detail);
    this.setState({ info: detail });
    try {
      console.error('[fatal] render boundary caught:', detail);
    } catch { /* never throw from the shield */ }
  }

  private copy = (): void => {
    try {
      void navigator.clipboard?.writeText(this.state.info || String(this.state.error ?? ''));
      alert('نُسخ التفصيل · Détail copié');
    } catch { /* clipboard may be unavailable */ }
  };

  private retry = (): void => {
    this.setState({ error: null, info: '' });
  };

  private reload = (): void => {
    try {
      window.location.reload();
    } catch { /* unreachable */ }
  };

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div dir="rtl" className="h-dvh w-full overflow-auto bg-[#0b1220] text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-lg bg-[#0e1522] border border-red-500/60 rounded-2xl p-6 text-center shadow-2xl">
          <p className="text-red-300 font-bold text-lg">عطل حرج في العرض — التطبيق توقف بأمان</p>
          <p className="mt-1 text-sm text-slate-400">Panne d'affichage — l'application s'est arrêtée sans toucher au registre (vos ventes sont sauves dans SQLite)</p>
          <pre dir="ltr" className="mt-4 max-h-40 overflow-auto text-left text-xs font-mono bg-black/50 border border-[#2b3a4f] rounded-xl p-3 whitespace-pre-wrap break-all">{this.state.info}</pre>
          <div className="mt-5 flex gap-2">
            <button onClick={this.reload} className="flex-1 py-2.5 px-3 bg-gradient-to-r from-emerald-500 to-emerald-400 text-black rounded-xl text-sm font-bold cursor-pointer">إعادة التحميل (F5) · Recharger</button>
            <button onClick={this.copy} className="flex-1 py-2.5 px-3 bg-[#162030] border border-[#2b3a4f] text-slate-200 rounded-xl text-sm font-semibold cursor-pointer">نسخ التفاصيل · Copier</button>
            <button onClick={this.retry} className="flex-1 py-2.5 px-3 bg-[#162030] border border-[#2b3a4f] text-slate-400 rounded-xl text-sm cursor-pointer">محاولة المتابعة · Réessayer</button>
          </div>
        </div>
      </div>
    );
  }
}

/** Photographable async failures (unhandled rejections / script errors). */
export function installAsyncErrorPanel(): void {
  if (typeof window === 'undefined') return;
  try {
    const seen = new Set<string>();
    const show = (label: string, message: string): void => {
      const key = `${label}:${message}`.slice(0, 200);
      if (seen.has(key) || seen.size > 2) return;
      seen.add(key);
      persistFatal(label, message);
      try {
        const box = document.createElement('div');
        box.setAttribute('dir', 'rtl');
        box.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:99999;max-width:min(480px,90vw);background:#0e1522;color:#fca5a5;border:1px solid rgba(239,68,68,.6);border-radius:12px;padding:10px 12px;font-size:12px;font-family:monospace;white-space:pre-wrap;word-break:break-all;box-shadow:0 8px 30px rgba(0,0,0,.5)';
        box.textContent = `⚠ ${label}: ${message}`.slice(0, 600);
        const close = document.createElement('button');
        close.textContent = '✕';
        close.style.cssText = 'float:left;margin-left:8px;cursor:pointer;background:none;border:none;color:#94a3b8;font-size:14px';
        close.onclick = () => { try { box.remove(); } catch { /* noop */ } };
        box.prepend(close);
        document.body.appendChild(box);
      } catch { /* the shield never throws */ }
    };
    window.addEventListener('error', (e) => {
      try { show('error', String((e as ErrorEvent).message ?? e)); } catch { /* noop */ }
    });
    window.addEventListener('unhandledrejection', (e) => {
      try {
        const r = (e as PromiseRejectionEvent).reason;
        show('promise', r instanceof Error ? `${r.name}: ${r.message}` : String(r));
      } catch { /* noop */ }
    });
  } catch { /* noop */ }
}
