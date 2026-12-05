import { formatRupees, toPaise } from '../engine/money';
import type { SplitResult } from '../engine/types';
import { num } from './formState';

/**
 * The bill checking its own reading (D-18, E3.3).
 *
 * This is the whole argument for letting a model near a bill at all: it
 * proposes strings, the engine recomputes from them, and the total printed on
 * the paper says whether the reading was right. No confidence score competes
 * with it, because none of them is evidence and this is.
 *
 * So it is stated as a figure in rupees, on its own, next to the two numbers it
 * came from — not as a warning icon, and not as the fourth line of a list. A
 * disagreement here means somebody is about to be asked for the wrong amount.
 *
 * The engine already emits this same comparison as prose in `result.warnings`,
 * and has since v1. `isCrossCheckWarning` in `engineWarnings.ts` is what filters
 * that copy out where this component is shown, so the owner is told once,
 * properly, rather than twice.
 *
 * It computes NOTHING about the split. `result.payable` came from the engine
 * and the printed figure came off the page; the only arithmetic here is one
 * subtraction, so that the sentence can say how far apart they are.
 */

interface Props {
  result: SplitResult | null;
  /** The form's `printedPayable`, as typed or as read. Empty means no check. */
  printedPayable: string;
  /** Said differently when the figures came from a photograph rather than a keyboard. */
  fromBill?: boolean;
}

export function CrossCheck({ result, printedPayable, fromBill }: Props) {
  if (!result || printedPayable.trim() === '') return null;

  const printed = toPaise(num(printedPayable));
  const delta = result.payable - printed;

  if (delta === 0)
    return (
      <p className="crosscheck ok" role="status">
        <span className="crosscheck-line">
          ✓ Computed total <span className="amount">₹{formatRupees(result.payable)}</span> —
          exactly the amount printed on the bill.
        </span>
        <span className="hint">
          {fromBill
            ? 'Every rate and reading read off the bill adds back up to the bill. That is the check that matters.'
            : 'Every rate and reading you typed adds back up to the bill.'}
        </span>
      </p>
    );

  const over = delta > 0;
  return (
    <p className="crosscheck bad" role="alert">
      <span className="crosscheck-figure">₹{formatRupees(Math.abs(delta))}</span>
      <span className="crosscheck-line">
        {over ? 'more than' : 'less than'} the bill says. This app computes{' '}
        <span className="amount">₹{formatRupees(result.payable)}</span>; the bill is printed as{' '}
        <span className="amount">₹{formatRupees(printed)}</span>.
      </span>
      <span className="hint">
        {fromBill
          ? 'Something was read wrong — most often a rate from the wrong row of the tariff table, ' +
            'or a reading with a digit missing. The fields marked “from bill” below are all ' +
            'editable: correct one against the paper and this figure moves.'
          : 'Re-check the rates and the two meter readings against the bill.'}
        {!over &&
          ' A total that is LOW usually means a rate was left empty, which drops that charge ' +
            'from the split entirely.'}
      </span>
    </p>
  );
}
