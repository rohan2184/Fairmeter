/**
 * Warnings the engine emits as prose, recognised so the UI can show one of them
 * properly instead of as the fourth line of a list (E3.3).
 *
 * Matching the engine's own sentence by its opening words is a coupling, and it
 * is the deliberate one: v2's acceptance condition is that nothing under
 * `engine/` changes, and giving `SplitResult` a structured field for the
 * printed-payable comparison would change it. The sentence is asserted in
 * `engine.test.ts`, so it cannot drift silently.
 *
 * Its own file rather than `CrossCheck.tsx` because a module that exports a
 * component should export only components.
 */
export const isCrossCheckWarning = (warning: string): boolean =>
  warning.startsWith('Computed total ');
