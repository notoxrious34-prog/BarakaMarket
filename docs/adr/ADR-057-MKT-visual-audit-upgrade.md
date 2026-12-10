# ADR-057 — Visual Audit Upgrade (v1.10.x → v1.11.0): verified-real vs vision-noise

- Status: ACCEPTED (2026-12-10) — live iron audit, 15 AR/FR shots + night spot.
- Scope: LIGHT visuals only. Night frozen. No schema, no fiscal logic, no amounts.
- Method: every vision finding re-verified against source before any edit.
  Vision-OCR noise is NOT fixed (fixing it would be speculation — forbidden).

## 1. Findings CONFIRMED in code (fixed by this ADR)

| # | Finding | Root cause | Fix |
|---|---------|-----------|-----|
| R1 | Z TVA `+` amounts scramble (`DZD 0+`) | `+{formatDZD}` without bidi isolation in RTL cell (DailyZReportView:473,479). Cart panel already does it right (PosFiscalTotals:29,36) | wrap in `<span dir="ltr">` (precedent pattern) |
| R2 | Z 9%/19% values unreadable in daylight | `text-amber-300`/`text-purple-300` on white via `html.light` mapping | light overrides → amber-800 `#92400E`, purple-800 `#5B21B6` + contrast pairs |
| R3 | Supplier debt summary dark in light | `from-amber-950/60…` gradient card + `text-amber-200/300` (no light mapping) | semantic hook `mkt-debt-summary` + light rules (paper bg, ink text) |
| R4 | Supplier debt badges low contrast | `bg-amber-900/60 text-amber-300` | hook `mkt-debt-badge` + light rules (wash bg, dark ink) |
| R5 | Supplier name truncated (`...RL CEVITAL`) | `truncate` on name span | remove `truncate`, `min-w-0` + wrap |
| R6 | Bon-table money scrambles (`DZD 000 29`) | `formatDZD` cells without `dir` (606,609,612) + qty `+n unit` (603) | add `dir="ltr"` |
| R7 | Settings phone renders reversed | phone `<input>` without `dir` in RTL form | `dir="ltr"` on phone input |
| R8 | NIF value low contrast in light | `text-amber-300` on light input bg | hook `mkt-nif-value` + light rule → amber-800 |
| R9 | License contact phone reverses | line 418 no `dir` (email already isolated) | `dir="ltr"` |
| R10 | Navbar `الديون (F9)` mislabels | orphan label: F9 is bound ONLY to `pos.credit` (shortcuts.ts:32); no nav handler exists | drop `(F9)` from label+title (AR+FR) |
| R11 | Category tabs cut with no cue | `overflow-x-auto no-scrollbar`, no affordance | `.tabs-fade` end-fade mask (theme-neutral) |
| R12 | `120500 g` unreadable weight | `formatGrams` has no thousands grouping | group with narrow space + test update |
| R13 | Role chip prints raw `owner` (FR) | Navbar prints `session.role` verbatim | localized role map (مالك/Gérant…) |
| R14 | Z money `DZD 0` vs `0.00 DZD` | `formatDZD(x,false)` in fiscal report hides millimes | default 2-decimals in Z KPIs/table/cards |

## 2. Vision reports REJECTED after code proof (no edit)

| Claim | Proof |
|---|-------|
| `(المعدل _المنخفض)` underscore | source has `المعدل المنخفض` (DailyZReportView:471) — OCR noise |
| `Date: 2026--12-10`, `2026-10-12` | `viewDate` is ISO `YYYY-MM-DD`; `tvClosedAt ?? '…'` — OCR noise on `…` |
| `Rapide F1` conflict | kbd renders `F11` (PosView:309), registry `pos.rapide:[F11]` — misread |
| `Space` double-binding | footer legend + pay button = SAME `pos.checkout` action — normal UX |
| `F9` nav-vs-credit conflict | no nav F9 handler exists; only label wrong (→R10) |
| Missing PIN dots | LoginScreen:239 renders `•`.repeat; lock input is `type=password` |
| NIF warning typo `لامالك` | source: `مقفَل: توجد فواتير…` — OCR noise |
| `#/N` cryptic | source: `#N · Alt+1..9` — misread |
| License step-3 "blocked" | root is `overflow-y-auto`; CTA below fold, reachable by scroll |

## 3. Accepted as designed (documented, not changed)

- Settings §1 amber vs §2 teal titles: intentional fiscal/legal semantic coding.
- License gold/amber brand sanctuary: brand surface, not module UI.
- Z `Heure: …` on PROVISOIRE ticket: honest unclosed-day state.
- Footer `0/0 registre`: ADR-054 parity honesty signal (has tooltip).
- License CTA below fold at 768px: page scrolls; no structural change.

## 4. Gates

- New `src/core/visual-audit-057.test.ts` (static regression net, MKT-056 style).
- `formatGrams` grouping test updated (RED→GREEN).
- `check-contrast.mjs` +2 pairs (amber-800, purple-800 on white).
- Iron proof: suppliers/Z/license-scroll/FR shots + zoom crops of the
  three rejected OCR claims + night spot. Then baraka-release protocol.
