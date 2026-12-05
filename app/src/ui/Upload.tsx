import { useRef, useState } from 'react';
import {
  ACCEPT,
  checkFile,
  checkTotal,
  extract,
  type CheckedFile,
  type Fetcher,
  type Shrinker,
} from '../extract/client';
import type { ScanPage } from '../storage/scans';
import type { ExtractCandidate, ExtractIssue, ExtractResult } from '../extract/types';

/**
 * Read the bill instead of typing it (E3.1).
 *
 * Two rules shape this control, and both come from D-18. The model PROPOSES:
 * nothing it returns is saved, calculated on, or allowed to overwrite the form
 * without the owner seeing it land. And the form must survive every failure —
 * a rejected file, a dead network, an unreadable page all leave what was typed
 * exactly where it was, because the app worked without this feature and has to
 * keep working when the feature does not.
 *
 * It asks for BOTH SIDES. The rates are printed on the back (the tariff table),
 * and a photograph of the front alone produces a candidate with readings and no
 * rates — which is a recognisable shape the Lambda names `back-page-missing`,
 * but a worse thing to discover after the upload than before it (D-27).
 */

interface Props {
  providerId: string;
  planId: string;
  /**
   * Applied to the form by the caller. This component never edits the bill.
   *
   * `pages` is what was actually SENT — the downscaled copy where a photograph
   * was over the cap — so the caller can keep it beside the cycle it produces
   * (D-19, D-28). Handed over here rather than fetched later because these
   * bytes exist nowhere else: a `File` the owner picked is gone once the picker
   * is cleared.
   */
  onCandidate: (candidate: ExtractCandidate, pages: ScanPage[]) => void;
  /** Injected in tests. The real one is the browser's (E3.1). */
  fetcher?: Fetcher;
  /** Injected in tests; the real one needs a canvas. Absent = refuse, never pass. */
  shrink?: Shrinker;
}

type Phase =
  /** Nothing picked. The state the app is in for every owner who types. */
  | { kind: 'idle' }
  /** Files chosen and checked, nothing sent. The owner can still back out. */
  | { kind: 'ready' }
  /** In flight. There is a Cancel beside it — no spinner without a way out. */
  | { kind: 'sending' }
  /** Named, actionable, and the form is untouched. */
  | { kind: 'failed'; error: ExtractIssue }
  /** A candidate went into the form. The warnings are what to look at. */
  | { kind: 'read'; warnings: ExtractIssue[] };

const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

/** Turns a `back-page-missing` into the sentence that names the actual fix. */
const headline = (warnings: ExtractIssue[]): string => {
  if (warnings.some((w) => w.code === 'back-page-missing'))
    return 'Read, but the rates are missing — those are on the back of the bill.';
  if (warnings.some((w) => w.code === 'wrong-provider'))
    return 'Read, but this looks like a bill from a different utility.';
  const missing = warnings.filter((w) => w.code === 'missing-field').length;
  return missing === 0
    ? 'Every field was read from the bill. Check them against the paper before saving.'
    : `Read, with ${missing} field${missing === 1 ? '' : 's'} left empty for you to type.`;
};

export function Upload({ providerId, planId, onCandidate, fetcher, shrink }: Props) {
  const [files, setFiles] = useState<CheckedFile[]>([]);
  const [rejected, setRejected] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const input = useRef<HTMLInputElement>(null);
  /** Set while a call is in flight; a later answer to an abandoned call is dropped. */
  const attempt = useRef(0);

  const pick = async (chosen: FileList | null) => {
    if (!chosen || chosen.length === 0) return;
    const checked: CheckedFile[] = [];
    const refused: string[] = [];
    for (const file of Array.from(chosen)) {
      const verdict = await checkFile(file, shrink);
      if (verdict.ok) checked.push(verdict.file);
      else refused.push(verdict.reason);
    }
    const next = [...files, ...checked];
    const tooMuch = checkTotal(next);
    setFiles(tooMuch ? files : next);
    setRejected(tooMuch ? [...refused, tooMuch] : refused);
    setPhase(tooMuch || next.length === 0 ? { kind: 'idle' } : { kind: 'ready' });
    // So picking the same file twice in a row still fires a change event.
    if (input.current) input.current.value = '';
  };

  const remove = (index: number) => {
    const next = files.filter((_, i) => i !== index);
    setFiles(next);
    setRejected([]);
    setPhase(next.length === 0 ? { kind: 'idle' } : { kind: 'ready' });
  };

  const send = async () => {
    const mine = ++attempt.current;
    setRejected([]);
    setPhase({ kind: 'sending' });
    const result: ExtractResult = await extract(files, providerId, planId, fetcher);
    // The owner cancelled, or started again. Their form is not this call's to
    // touch any more.
    if (mine !== attempt.current) return;
    if (!result.ok) {
      setPhase({ kind: 'failed', error: result.error });
      return;
    }
    const { ok: _ok, ...candidate } = result;
    onCandidate(
      candidate,
      files.map(({ name, kind, bytes }) => ({ name, kind, bytes })),
    );
    setPhase({ kind: 'read', warnings: candidate.warnings });
  };

  /** Abandons the answer, not the request: there is no way to un-send a POST. */
  const cancel = () => {
    attempt.current++;
    setPhase(files.length > 0 ? { kind: 'ready' } : { kind: 'idle' });
  };

  const startOver = () => {
    attempt.current++;
    setFiles([]);
    setRejected([]);
    setPhase({ kind: 'idle' });
  };

  const sending = phase.kind === 'sending';

  return (
    <div className="reader print-hide" id="upload">
      <p className="reader-title">Read it off the bill</p>
      <p className="hint">
        Send <strong>both sides</strong> — the readings are on the front and the rates are in the
        tariff table on the back. The PDF the utility emailed, or two photographs. The fields
        below fill in for you to check, and nothing is saved until you confirm.
      </p>

      {/* A label styled as a button rather than the browser's own control, which
          cannot be styled and says "No file chosen" in the browser's words. The
          input stays in the label, so a click, a tap and the keyboard all reach it. */}
      <label className={`file-pick${sending ? ' is-disabled' : ''}`}>
        <input
          ref={input}
          className="visually-hidden"
          type="file"
          accept={ACCEPT}
          multiple
          // `capture` is what turns the picker into the camera on a phone, which
          // is the actual use case: the bill is in the stairwell, not the inbox.
          capture="environment"
          aria-label="Bill — front and back"
          disabled={sending}
          onChange={(e) => void pick(e.target.files)}
        />
        {files.length === 0
          ? 'Choose the bill — front and back'
          : files.length === 1
            ? 'Add the back of the bill'
            : 'Add another page'}
      </label>

      {files.length > 0 && (
        <ul className="uploads">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`}>
              <span className="upload-name">{i === 0 ? 'Front' : 'Back'} — {f.name}</span>
              <span className="hint">
                {f.kind.toUpperCase()} · {mb(f.bytes.length)} MB
                {f.originalBytes !== undefined &&
                  ` · shrunk from ${mb(f.originalBytes)} MB to fit the upload limit`}
              </span>
              <button type="button" className="link" disabled={sending} onClick={() => remove(i)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {rejected.length > 0 && (
        <ul className="warnings">
          {rejected.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}

      <div className="reader-actions">
        {!sending && (
          <button type="button" disabled={files.length === 0} onClick={() => void send()}>
            {phase.kind === 'read' || phase.kind === 'failed' ? 'Read it again' : 'Read the bill'}
          </button>
        )}
        {sending && (
          <>
            <button type="button" disabled>
              Reading the bill…
            </button>
            <button type="button" className="ghost" onClick={cancel}>
              Cancel
            </button>
          </>
        )}
        {files.length > 0 && !sending && (
          <button type="button" className="ghost" onClick={startOver}>
            Start over
          </button>
        )}
      </div>

      {sending && (
        <p className="hint" role="status">
          This takes a few seconds. You can keep typing — nothing is overwritten until it
          answers, and Cancel leaves the form exactly as it is.
        </p>
      )}

      {phase.kind === 'failed' && (
        <p className="check bad" role="alert">
          {phase.error.message} Nothing in the form was changed — you can type the bill in
          instead.
        </p>
      )}

      {phase.kind === 'read' && (
        <>
          <p className="check ok" role="status">
            {headline(phase.warnings)}
          </p>
          {phase.warnings.length > 0 && (
            <ul className="warnings">
              {phase.warnings.map((w, i) => (
                <li key={i}>
                  {w.field ? <strong>{w.field}: </strong> : null}
                  {w.message}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
