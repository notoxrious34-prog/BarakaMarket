# ADR-058 — Field-Audit Activation Chain (AK2 E2E) + maxVer Warning + License Page M-D1

- Status: ACCEPTED (2026-12-20) — field audit of v1.12.0, live + automated proof.
- Scope: licensing path only (input, boot assessor, gate refresh, meta mirror,
  machine seed) + license-page layout/token purity. No schema change, no money
  formula change, no new dependency. Uncommitted at acceptance; commit pending
  explicit owner order.

## 1. Defect chain confirmed (each link reproduced before its fix)

A production AK2 key (min 299 chars, 349 with spare+maxVer) could never be
activated end-to-end. Four independent breaks compounded:

| # | Break | Root cause | Fix |
|---|-------|------------|-----|
| C1 | Input truncated AK2 | `LicenseManagerView` key field `maxLength={92}` (v1-era cap) | cap `4096`; placeholder `AK-… / AK2-…` |
| C2 | Boot assessor rejected AK2 | `SessionContext` called v1-only `validateLicense` (Regex `AK-`) → every AK2 install read as broken at each boot | shared `validateAnyLicense` (AK2 envelope OR v1, optional pubkey injection for tests) |
| H1 | Gate not refreshed after activation | `licenseRev` bumped only on mirror restore, never on manual success — published verdict stayed "broken" until full restart | `refreshLicense()` clears broken state + bumps rev; called on v2 and v1 success |
| H2 | SQLite mirror dropped AK2 records | meta cap `512` both ends; a real AK2 record measured 528 chars | unified `LICENSE_META_MAX_LEN = 4096` (client store + server route) |

Regression suite: `src/core/license-ak2-path.test.ts` (RED before, GREEN after,
incl. a real signed AK2 through the boot assessor).

## 2. M-L2 — mirror/seed stability (browser lane)

- `saveStoredLicense` hand-rolled an untokened `POST /api/meta/...` → repeated
  401s in plain-browser dev and a missing SQLite mirror. Now writes ONLY via
  the shared token-aware `writeMetaKv` (invoke-first in the EXE lane).
- `getOrCreateMachineSeed` now seals a freshly minted seed into localStorage
  in the same call — the displayed HWID no longer rotates per fresh context.
- Accepted design limit (unchanged): a plain browser holds no loopback token
  (Zero-Trust; token relayed only by the Tauri shell), so browser-lane meta
  writes still 401 by design. The seed seal makes the browser HWID stable
  regardless; production writes go through invoke.

## 3. M-L1 — maxVer is a disclosed warning at boot, never a lock

Decision: an AK2 `maxVer` ceiling breached by the running build is published
as `licenseMaxVerWarning` (cap named, AR/FR, `role="status"`) and NEVER feeds
`licenseBroken`. Rationale: disconnecting a paying shop because an update
crossed a key's ceiling is a worse failure than a disclosed expiry; the hard
check remains at manual activation time in the License view.
`cmpVersion` was unified into `license-verify.ts` (single source; the view's
local copy deleted). v1 keys (no ceiling) never warn.

## 4. M-D1 — license page: CTA visible at the constitutional 1024×650

Proof by measurement (activate-button rect): 770 → 653 → 639 → 593 → 583–623
(fully inside a 650px viewport, dark AND light, zero horizontal overflow).
Changes: hard-coded hex surfaces → CSS-var tokens (`--bg-main/--bg-card/
--border-subtle/--text-*`, first tokens in this view); marketing feature cards
render at `xl` only; hero emblem hidden below `sm`; status chip merged to one
line; `dir="ltr"` + `min-w-0` on HWID/key/UL inputs.
Accepted tradeoff: below 1280px the three marketing cards are hidden (full
page returns on wide screens). Priority is constitutional: action > promotion.

## 5. Live evidence (lane DB, production private key, scratch only)

- Stable HWID across reloads in one persistent browser profile.
- Real AK2 (299 chars) pasted faithfully (299/299), accepted, perpetual state
  shown; still active after full reload + re-login (boot assessor path).
- Cash refund guard, return approval (`RET-2026-000001`, refund 18000 ct),
  settlement (`Q-2026-000001`, timbre 1000 ct per Art. 136), and legal Z close
  (`Z-2026-000001`, hash-chained from GENESIS; repeat close refused) all proven
  against the running lane. Throwaway AK2 file deleted after proof.

## 6. Gates at acceptance

G1 lint 0 errors · G2 637/637 · G3 cargo 63/63 · G4 build + verify:release
PASS · G5 dual-lane parity (license paths) + 650px geometry proven live.
