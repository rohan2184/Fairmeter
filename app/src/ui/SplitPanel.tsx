import { useState, type ReactNode } from 'react';
import { formatRupees } from '../engine/money';
import type { SplitResult } from '../engine/types';
import { fmtUnits, fullSummary, householdMessage } from '../export/text';
import { Rail } from './Rail';

interface Props {
  result: SplitResult | null;
  /** What is still missing, when there is no result yet. */
  issues: string[];
  billingMonth: string;
  saved: boolean;
  onSave: () => void;
  /**
   * Why saving is not allowed yet, in the owner's words. Set while a candidate
   * is waiting to be confirmed (D-18, E3.4). The real gate is in `saveCycle`;
   * this is what makes it legible rather than a button that does nothing.
   */
  blocked?: string;
  /**
   * One sentence about something that happened on the last save but did not
   * stop it — today, only a scan that could not be kept (D-28, E4.1). The cycle
   * is saved when this shows; that is the whole point of it being a note.
   */
  note?: string;
  /** The printed-payable comparison, given its own space (E3.3). */
  crossCheck?: ReactNode;
  /**
   * Warnings this panel should not repeat because something else is showing
   * them properly. Used for the cross-check, which the engine also emits as
   * prose in `result.warnings`.
   */
  hideWarning?: (warning: string) => boolean;
}

/**
 * The answer, kept beside the form rather than at the end of it.
 *
 * On a wide screen this sticks to the top of the viewport while the form
 * scrolls under it, so every reading typed in is seen landing on somebody's
 * share. Before the form has enough in it, the same panel holds the list of
 * what is still missing — the space where the answer will be, saying why it
 * isn't there yet.
 */
export function SplitPanel({
  result,
  issues,
  billingMonth,
  saved,
  onSave,
  blocked,
  note,
  crossCheck,
  hideWarning,
}: Props) {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    } catch {
      setCopied('failed');
    }
  };

  if (!result) {
    return (
      <section className="card panel panel-waiting" id="split">
        <div className="panel-head">
          <h2>The split</h2>
        </div>
        <h3>Before this can be calculated</h3>
        <ul className="todo">
          {issues.map((i, k) => (
            <li key={k}>{i}</li>
          ))}
        </ul>
      </section>
    );
  }

  const sumOfShares = result.shares.reduce((a, s) => a + s.total, 0);
  const balanced = sumOfShares === result.payable;
  const shown = hideWarning ? result.warnings.filter((w) => !hideWarning(w)) : result.warnings;

  return (
    <section className="card panel" id="split">
      <div className="panel-head">
        <h2>The split</h2>
        <span className="panel-month">{billingMonth}</span>
      </div>

      {shown.length > 0 && (
        <ul className="warnings">
          {shown.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}

      {crossCheck}

      <Rail
        compact
        shares={result.shares.map((s) => ({
          id: s.householdId,
          name: s.name,
          ratio: s.ratio,
          total: s.total,
        }))}
      />

      <div className="shares">
        {result.shares.map((s, i) => (
          <div className="share" key={s.householdId} data-seg={(i % 3) + 1}>
            <span className="share-name">{s.name}</span>
            <span className="share-amount">₹{formatRupees(s.total)}</span>
            <span className="share-meta">
              {fmtUnits(s.units)} units · {(s.ratio * 100).toFixed(1)}%
            </span>
          </div>
        ))}
      </div>

      <p className="panel-total">
        <span>Bill total</span>
        <span className="panel-total-value">₹{formatRupees(result.payable)}</span>
      </p>

      <p className={balanced ? 'check ok' : 'check bad'}>
        {balanced ? (
          <>
            ✓ Shares add up to <span className="amount">₹{formatRupees(sumOfShares)}</span> —
            exactly the bill total, to the paisa.
          </>
        ) : (
          <>
            ✗ Shares add up to <span className="amount">₹{formatRupees(sumOfShares)}</span> but
            the bill is <span className="amount">₹{formatRupees(result.payable)}</span>.
          </>
        )}
      </p>

      <div className="panel-actions print-hide">
        <button onClick={() => copy('all', fullSummary(result, billingMonth))}>
          {copied === 'all' ? 'Copied ✓' : 'Copy summary of everyone'}
        </button>
        {result.shares.map((s) => (
          <button
            key={s.householdId}
            className="ghost"
            onClick={() => copy(s.householdId, householdMessage(result, s, billingMonth))}
          >
            {copied === s.householdId ? 'Copied ✓' : `Copy message for ${s.name}`}
          </button>
        ))}
        <button className="ghost" onClick={onSave} disabled={saved || blocked !== undefined}>
          {saved ? 'Saved ✓' : 'Save this cycle'}
        </button>
        {blocked && (
          <p className="hint" role="status">
            {blocked} Check them against the paper and confirm above, then this saves.
          </p>
        )}
        {note && (
          <p className="hint" role="status">
            {note}
          </p>
        )}
        {copied === 'failed' && (
          <p className="hint">Clipboard blocked by the browser — select the text and copy manually.</p>
        )}
        <p className="hint">
          Saving keeps this cycle in History, so the next one starts from these readings.
        </p>
        <button className="link" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
    </section>
  );
}
