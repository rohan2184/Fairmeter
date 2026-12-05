import type { ExtractCandidate } from '../extract/types';
import type { BillFields } from './formState';

/**
 * Which values in the form were read off the bill rather than typed (D-18, E3.2).
 *
 * The extracted values land in the NORMAL fields — there is no separate
 * "extracted" form, and no read-only state to escape from. What a mark adds is
 * provenance: this number came from a photograph and nobody has looked at it
 * yet. Every marked field stays fully editable, and editing one clears its
 * mark, because the moment a person types over a value it is theirs and the
 * flag would be a lie.
 *
 * Marks are deliberately NOT part of `BillFields`. They are not a property of
 * the bill, they are a property of this session's confidence in it, and they
 * must never reach the engine, the store or an export.
 */
export interface ReadMarks {
  /** `BillFields` keys whose value came from the bill. */
  fields: ReadonlySet<string>;
  /** Rate keys, under `fields.rates`, whose value came from the bill. */
  rates: ReadonlySet<string>;
}

export const noMarks = (): ReadMarks => ({ fields: new Set(), rates: new Set() });

export const anyMarks = (marks: ReadMarks): boolean =>
  marks.fields.size > 0 || marks.rates.size > 0;

export const isMarked = (marks: ReadMarks, key: keyof BillFields | string): boolean =>
  marks.fields.has(String(key));

export const isRateMarked = (marks: ReadMarks, key: string): boolean => marks.rates.has(key);

/**
 * The marks a candidate arrives with: exactly the fields whose status is
 * `read`.
 *
 * `missing` and `rejected` are not marked, and that is the point — they were
 * left empty for the owner to type (D-22), so a mark on them would claim the
 * bill said something it did not.
 */
export function marksFrom(candidate: ExtractCandidate): ReadMarks {
  const fields = new Set<string>();
  for (const [key, status] of Object.entries(candidate.status.fields))
    if (status === 'read') fields.add(key);
  const rates = new Set<string>();
  for (const [key, status] of Object.entries(candidate.status.rates))
    if (status === 'read') rates.add(key);
  return { fields, rates };
}

/** One field edited by hand: its mark goes, every other mark stays. */
export function unmark(marks: ReadMarks, key: string): ReadMarks {
  if (!marks.fields.has(key)) return marks;
  const fields = new Set(marks.fields);
  fields.delete(key);
  return { fields, rates: marks.rates };
}

export function unmarkRate(marks: ReadMarks, key: string): ReadMarks {
  if (!marks.rates.has(key)) return marks;
  const rates = new Set(marks.rates);
  rates.delete(key);
  return { fields: marks.fields, rates };
}
