/**
 * The Message-IDs of sent messages that carry opt-in tracking, for the
 * `tracked` list filter. `src/instrumentation.ts` connects the API's lookup
 * (`apiTrackedLookup` in tracking.ts) at start-up; before that, and in tests
 * that do not set one, the default knows of none.
 */

export type TrackedLookup = (session: { address: string }) => Promise<Set<string>>;

const holder = globalThis as typeof globalThis & { __rexoWebmailTrackedLookup?: TrackedLookup };

const none: TrackedLookup = async () => new Set();

/** The lookup in use. */
export function trackedLookup(): TrackedLookup {
  return holder.__rexoWebmailTrackedLookup ?? none;
}

/** Replaces the lookup (at start-up, or in tests); `null` goes back to the default. */
export function setTrackedLookup(lookup: TrackedLookup | null): void {
  holder.__rexoWebmailTrackedLookup = lookup ?? undefined;
}
