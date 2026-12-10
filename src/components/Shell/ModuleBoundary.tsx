/**
 * P1 (EB1) — per-module error boundary. The root shield (RootErrorBoundary)
 * saves the whole till; this one saves the SALE: a crash in the cart lines,
 * the totals island or the payment modal degrades to a compact retry card
 * instead of blanking the POS. Contract:
 * - fallback is always human AR/FR copy (module-fault), never a code;
 * - the fault is persisted per module (photographable, retry-scoped);
 * - retry remounts the module (key bump), home returns to the till.
 *
 * @module components/Shell/ModuleBoundary
 */
import React from 'react';
import { recordModuleFault, clearModuleFault, moduleFallbackCopy } from '../../core/module-fault';

interface ModuleBoundaryProps {
  children: React.ReactNode;
  /** Fault namespace, e.g. "pos-cart" (storage key + audit label). */
  module: string;
  lang: 'ar' | 'fr';
  /** Till-safe escape: cart keeps its data, payment returns to the cart. */
  onHome?: () => void;
  homeLabel?: string;
}

interface ModuleBoundaryState {
  error: Error | null;
  info: string;
  attempt: number;
}

export class ModuleBoundary extends React.Component<ModuleBoundaryProps, ModuleBoundaryState> {
  state: ModuleBoundaryState = { error: null, info: '', attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<ModuleBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const detail = `${error.name}: ${error.message}\n${info.componentStack ?? ''}`.slice(0, 2000);
    recordModuleFault(this.props.module, detail);
    this.setState(prev => ({ info: detail, attempt: prev.attempt }));
    try {
      console.error(`[module:${this.props.module}] boundary caught:`, detail);
    } catch { /* the shield never throws */ }
  }

  private retry = (): void => {
    clearModuleFault(this.props.module);
    this.setState(prev => ({ error: null, info: '', attempt: prev.attempt + 1 }));
  };

  private home = (): void => {
    clearModuleFault(this.props.module);
    this.setState({ error: null, info: '', attempt: 0 });
    try {
      this.props.onHome?.();
    } catch { /* home must never throw */ }
  };

  render(): React.ReactNode {
    // The attempt key remounts the module on retry — a poisoned instance
    // state can never survive the "retry" click.
    if (!this.state.error) return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
    const copy = moduleFallbackCopy(this.props.lang);
    const ar = this.props.lang === 'ar';
    return (
      <div className="rounded-2xl border border-rose-700/60 bg-[#160f14] p-4 text-center" role="alert">
        <p className="font-bold text-rose-200 text-sm">{copy.title}</p>
        <p className="mt-1 text-xs text-slate-400">{copy.sub}</p>
        <details className="mt-2 text-start">
          <summary className="text-[11px] text-slate-500 cursor-pointer">
            {ar ? 'تفاصيل تقنية' : 'Détails techniques'}
          </summary>
          <pre dir="ltr" className="mt-1 max-h-24 overflow-auto text-left text-[11px] font-mono bg-black/50 border border-[#2b3a4f] rounded-lg p-2 whitespace-pre-wrap break-all text-slate-400">
            {this.state.info || String(this.state.error ?? '')}
          </pre>
        </details>
        <div className="mt-3 flex gap-2 justify-center">
          <button
            type="button"
            onClick={this.retry}
            className="py-1.5 px-4 bg-emerald-600/90 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold cursor-pointer"
          >
            {copy.retry}
          </button>
          {this.props.onHome && (
            <button
              type="button"
              onClick={this.home}
              className="py-1.5 px-4 bg-[#1e293b] hover:bg-[#2b3a4f] text-slate-200 border border-[#2b3a4f] rounded-lg text-xs font-bold cursor-pointer"
            >
              {this.props.homeLabel ?? copy.home}
            </button>
          )}
        </div>
      </div>
    );
  }
}
