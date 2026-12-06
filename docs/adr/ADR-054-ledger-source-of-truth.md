# ADR-054 — Single Source of Truth: the Lane Owns the Ledger

- **Status:** DECIDED — approved by owner 2026-12-06 (with live-shop backfill condition).
- **Trigger:** production gap 2026-12-05 — SQLite held 13 COMPLETED sales,
  UI memory froze at 2 (FACT-43/44). Z-memory, ticket preview and Compta
  (all memory-fed) under-reported; the P0b banner + close-refusal worked.
- **Verdict:** no money lost (lane intact). Root cause class: DUAL SOURCE OF
  TRUTH — `sales` boots from `localStorage` only (`AppContext:412`) and never
  reconciles from SQLite. Any local loss desyncs permanently. Boot-reconcile
  alone would be patchwork; this ADR removes the duality.

## Decision

1. **SQLite is the sole system of record** for fiscal data. UI memory is a
   read-through display cache: built FROM the lane, verified AGAINST it,
   never trusted alone. Every financial screen reads via `useFiscalDay()`
   (lane-first, cache-fallback, source-labelled).
2. **Reconciliation protocol** (`core/sales-ledger.ts`, pure + tested):
   fingerprint compare (`daily_z` count+TTC vs memory) on boot, after every
   fiscal event (commit/void/outbox-drain), on window focus and day change;
   on mismatch fetch day summaries, diff by `invoice_number`, adopt missing
   rows via full-row read, one `auditFiscal('sale.adopt', …)` per row.
   No lane writes, no renumbering, no outbox interference — idempotent.
3. **New lane reads (dual-lane parity, read-only):** `sales_day` summary
   (Rust, mirrors `listSalesByDay`) + `sale_full(id)` full row + items
   (both lanes) + `GET /api/sales/:id/full`. CANCELLED rows adopt as
   visible journal rows, never dropped.
4. **Fiscal-day centralisation:** every financial date comparison routes via
   `core/fiscal-day.ts` (Africa/Algiers). `toISOString().slice` is banned
   for fiscal purposes; `browser-lane-guard` enforces it.
5. **Observability:** permanent footer parity indicator (memory n / lane n +
   last-verify time) replaces the mount-once banner; clock-jump sanity warn
   at boot (fiscal day is built on the clock).
6. **Live-shop backfill (owner condition):** on first boot after update,
   reconciliation adopts ALL lane COMPLETED sales missing from memory —
   including the 11 of 2026-12-05 and anything newer. Compta/Z complete
   instantly with zero cashier action.

## Consequences

- Shop keeps selling during rollout: change is client-read-only.
- Accepted display loss on adopted rows: `packMultiplier/packName` and
  `unit_cost_ht` are not lane-persisted (CAMV falls back to live PMP).
- Regression tests fail on pre-ADR code (gap adoption + UTC filter).
