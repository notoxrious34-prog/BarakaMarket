/**
 * P2-debt (pay-digit): who owns a keystroke inside the payment cockpit.
 *
 * The cockpit mixes remappable lane keys (F1 exact, F2 1000, … — the user
 * may remap them to ANY key, including digits) with real text fields
 * (tender amount, credit-client select). Without an explicit verdict,
 * typing "5000" with pay.1000 remapped to "5" would slam the preset on
 * every keystroke. The rule, in priority order:
 *   1. Escape always closes (even mid-typing — the shell owns it).
 *   2. Ctrl/Alt/Meta chords are never ours (browser/OS own them).
 *   3. Enter validates from the tender field or the void — but a SELECT
 *      keeps its native pick behaviour (choosing the credit client must
 *      not fire the payment).
 *   4. Printable characters inside a field belong to the field — lane
 *      presets never hijack typing.
 *   5. Non-printable lane keys (F1..F12) still fire from fields (they
 *      type nothing, so there is nothing to protect).
 *   6. Anything else is ignored (never preventDefaulted — typing stays
 *      alive everywhere).
 */
export type CockpitVerdict = 'close' | 'validate' | 'field' | 'lane' | 'ignore';

export interface CockpitKeyFacts {
  key: string;
  /** e.target tagName (INPUT, SELECT, TEXTAREA, DIV, …). */
  tag: string;
  /** Focus is specifically the tender-amount field. */
  tenderFocused: boolean;
  /** The remappable pay-lane registry matched this keystroke. */
  laneMatched: boolean;
  /** Ctrl/Alt/Meta held. */
  withModifier: boolean;
}

const FIELD_TAGS = ['INPUT', 'SELECT', 'TEXTAREA'];

export function cockpitKeyVerdict(f: CockpitKeyFacts): CockpitVerdict {
  if (f.key === 'Escape') return 'close';
  if (f.withModifier) return 'ignore';
  if (f.key === 'Enter') {
    const inField = FIELD_TAGS.includes(f.tag);
    return inField && !f.tenderFocused ? 'field' : 'validate';
  }
  const inField = FIELD_TAGS.includes(f.tag);
  if (inField && f.key.length === 1) return 'field';
  if (f.laneMatched) return 'lane';
  return inField ? 'field' : 'ignore';
}
