import { useEffect, useMemo, useState } from 'react';
import { split, validate } from './engine/split';
import type { ResidualPolicy, SplitOptions, SplitResult } from './engine/types';
import type { Shrinker } from './extract/client';
import type { ExtractCandidate } from './extract/types';
import { createLocalStore } from './storage/localStore';
import { defaultScanStore, type ScanPage } from './storage/scans';
import type { SavedCycle } from './storage/types';
import { BillForm } from './ui/BillForm';
import { CrossCheck } from './ui/CrossCheck';
import { isCrossCheckWarning } from './ui/engineWarnings';
import { Breakdown } from './ui/Breakdown';
import { CommonMeters } from './ui/CommonMeters';
import { Footer } from './ui/Footer';
import { Hero } from './ui/Hero';
import { Households } from './ui/Households';
import { History } from './ui/History';
import { MobileBar } from './ui/MobileBar';
import { SplitPanel } from './ui/SplitPanel';
import { TopBar, type StepState } from './ui/TopBar';
import { Upload } from './ui/Upload';
import { anyMarks, marksFrom, noMarks, unmark, unmarkRate, type ReadMarks } from './ui/readMarks';
import { openScan } from './ui/scanView';
import {
  blankBill,
  blankRow,
  fromCycle,
  nextCycleFrom,
  newId,
  sampleBill,
  sampleRows,
  submeterDates,
  toCommonMeters,
  toCommonRecords,
  toEngineInputs,
  toHouseholds,
  toOfficialBill,
  toProviderInput,
  toRecords,
  type BillFields,
  type CommonMeterRow,
  type HouseholdRow,
} from './ui/formState';
import './styles.css';

const store = createLocalStore();

/**
 * The scans, kept beside the cycles and separately from them (D-19, E4.1).
 *
 * A second store rather than a field on `SavedCycle`, because it is a different
 * medium with a different lifetime: `exportAll()` stays text-only JSON (E4.3),
 * and a browser with no IndexedDB at all gets a store that keeps nothing and
 * says so, which the app renders identically (D-28).
 */
const scans = defaultScanStore();

const startingRows = (): HouseholdRow[] => [blankRow('Ground floor', false), blankRow('First floor')];

const filled = (v: string) => String(v ?? '').trim() !== '';

/**
 * The canvas-based rescue for an oversized photograph, loaded on demand (D-27).
 *
 * It is passed down rather than imported by `Upload` so that a test renders the
 * control with no canvas and no dynamic import, and so nothing in this path is
 * in the bundle until a file is actually over the cap.
 */
const shrink: Shrinker = async (bytes, kind, limit) =>
  (await import('./extract/downscale')).shrinkImage(bytes, kind, limit);

export default function App() {
  const [bill, setBill] = useState<BillFields>(blankBill);
  const [rows, setRows] = useState<HouseholdRow[]>(startingRows);
  const [commonRows, setCommonRows] = useState<CommonMeterRow[]>([]);
  const [policy, setPolicy] = useState<ResidualPolicy>({ kind: 'proRata' });
  const [commonPolicy, setCommonPolicy] = useState<ResidualPolicy>({ kind: 'proRata' });
  const [cycles, setCycles] = useState<SavedCycle[]>(() => store.list());
  const [saved, setSaved] = useState(false);
  /** Which fields came off a bill rather than the keyboard (D-18, E3.2). */
  const [read, setRead] = useState<ReadMarks>(noMarks);
  /**
   * Set when a candidate has landed and nobody has said it is right yet.
   *
   * This is D-18's third clause made structural: the model proposes, the engine
   * computes, and A PERSON CONFIRMS. Until they do, `saveCycle` refuses — not
   * because the figures are unusable, but because a cycle in the store is a
   * thing other people are told they owe money by (E3.4).
   */
  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  /**
   * The pages of the bill just read, waiting for the cycle they belong to.
   *
   * They cannot be stored earlier: a scan is keyed by cycle id and there is no
   * cycle until someone saves one. They cannot be fetched later either — the
   * `File` the owner picked is gone once the picker is cleared — so they are
   * held here, in memory, for exactly as long as the candidate is on screen.
   */
  const [pendingScan, setPendingScan] = useState<ScanPage[]>([]);
  /** Said once, after a save, when the scan could not be kept (D-28). */
  const [scanNote, setScanNote] = useState<string | undefined>(undefined);
  /** Which saved cycles have a scan. Ids only — History must not load megabytes. */
  const [scanIds, setScanIds] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    void scans.ids().then((ids) => live && setScanIds(ids));
    return () => {
      live = false;
    };
  }, []);

  const { result, issues } = useMemo(
    () => compute(bill, rows, commonRows, policy, commonPolicy),
    [bill, rows, commonRows, policy, commonPolicy],
  );

  const apply = (cycle: SavedCycle, roll: boolean) => {
    const { bill: b, rows: r, commonRows: c } = roll ? nextCycleFrom(cycle) : fromCycle(cycle);
    setBill(b);
    setRows(r);
    setCommonRows(c);
    setPolicy(cycle.policy);
    setCommonPolicy(cycle.commonPolicy ?? { kind: 'proRata' });
    setSaved(false);
    // A saved cycle is one a person already confirmed, and every figure in it
    // was typed or has been checked. Loading it clears both, or the marks from
    // an abandoned extraction would follow it in.
    setRead(noMarks());
    setAwaitingConfirm(false);
    setPendingScan([]);
    setScanNote(undefined);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  /**
   * A candidate, applied. It lands in the ordinary fields — there is no second
   * form and nothing is read-only (D-18) — and everything the model actually
   * read is marked so the owner knows what to look at.
   *
   * The households, the common meters and both policies are untouched: a bill
   * says nothing about who lives here, and this must never disturb work the
   * owner has already done.
   */
  const applyCandidate = (candidate: ExtractCandidate, pages: ScanPage[]) => {
    setBill((current) => ({ ...candidate.fields, providerId: current.providerId, planId: current.planId }));
    setRead(marksFrom(candidate));
    setAwaitingConfirm(true);
    setPendingScan(pages);
    setScanNote(undefined);
    setSaved(false);
  };

  const clearAll = () => {
    setBill(blankBill());
    setRows(startingRows());
    setCommonRows([]);
    setPolicy({ kind: 'proRata' });
    setCommonPolicy({ kind: 'proRata' });
    setSaved(false);
    setRead(noMarks());
    setAwaitingConfirm(false);
    setPendingScan([]);
    setScanNote(undefined);
  };

  const saveCycle = () => {
    // The gate itself (E3.4). It lives HERE, at the one call that writes, and
    // not only on the button: a disabled button is a courtesy, and this is the
    // thing that makes "extraction alone writes nothing" true.
    if (awaitingConfirm) return;
    const id = newId();
    store.save({
      id,
      savedAt: new Date().toISOString(),
      label: bill.billingMonth || 'Untitled cycle',
      bill: toProviderInput(bill),
      households: toRecords(rows),
      commonMeters: toCommonRecords(commonRows),
      submeterPriorDate: bill.submeterPriorDate || undefined,
      submeterPreviousDate: bill.submeterPreviousDate || undefined,
      submeterReadingDate: bill.submeterReadingDate || undefined,
      policy,
      commonPolicy,
    });
    setCycles(store.list());
    setSaved(true);

    // The scan follows the cycle, and never the other way round: the figures
    // are the record and the image is a receipt, so a store that will not take
    // it is reported and nothing is undone (D-28).
    if (pendingScan.length > 0) {
      const pages = pendingScan;
      setPendingScan([]);
      void scans.put(id, pages).then((written) => {
        setScanNote(written.ok ? undefined : written.reason);
        if (written.ok) setScanIds((ids) => [...ids, id]);
      });
    }
  };

  /** Deleting a cycle deletes its scan. The receipt outliving the record is a leak. */
  const forgetCycle = async (id: string) => {
    await scans.remove(id);
    setScanIds((ids) => ids.filter((x) => x !== id));
  };

  const showScan = async (id: string) => {
    const pages = await scans.get(id);
    if (pages.length === 0) {
      // The store said this cycle had a scan and now it does not — a second tab
      // cleared it, or the browser evicted it. Correct the list, do not alarm.
      setScanIds((ids) => ids.filter((x) => x !== id));
      return;
    }
    if (!openScan(pages))
      alert('The browser would not open the scan — allow pop-ups for this site and try again.');
  };

  const month = bill.billingMonth || 'this cycle';
  const latest = cycles[0];

  /** Where you are in the form, for the bar at the top. */
  const steps: StepState[] = [
    { id: 'provider', label: 'Provider', done: true },
    { id: 'bill', label: 'Bill', done: filled(bill.officialPrevious) && filled(bill.officialPresent) },
    {
      id: 'households',
      label: 'Households',
      done: rows.length > 0 && rows.every((r) => !r.metered || filled(r.present)),
    },
    { id: 'shared', label: 'Shared', done: commonRows.length > 0, optional: true },
    { id: 'split', label: 'Split', done: result !== null },
  ];

  return (
    <div className="app">
      <TopBar steps={steps} />

      <Hero
        result={result}
        billingMonth={month}
        lastSaved={latest?.label || latest?.bill.billingMonth}
        onSample={() => (setBill(sampleBill()), setRows(sampleRows()), setSaved(false))}
        onContinue={() => latest && apply(latest, true)}
      />

      <main className="page shell">
        <p className="print-only print-head">Fairmeter — electricity bill split, {month}</p>

        <div className="shell-form">
          <BillForm
            value={bill}
            onChange={(b) => (setBill(b), setSaved(false))}
            read={read}
            onUnmark={(k) => setRead((m) => unmark(m, k))}
            onUnmarkRate={(k) => setRead((m) => unmarkRate(m, k))}
            reader={
              <>
                <Upload
                  providerId={bill.providerId}
                  planId={bill.planId}
                  onCandidate={applyCandidate}
                  shrink={shrink}
                />
                {awaitingConfirm && (
                  <div className="confirm print-hide">
                    <p className="reader-title">Check these against the bill</p>
                    <p className="lede">
                      Everything marked <span className="from-bill">from bill</span> below was read
                      off the page by a model, not typed by you. Correct anything that is wrong —
                      the fields are ordinary fields — and confirm when they match the paper.
                    </p>
                    <CrossCheck result={result} printedPayable={bill.printedPayable} fromBill />
                    <div className="reader-actions">
                      <button type="button" onClick={() => setAwaitingConfirm(false)}>
                        These match the bill
                      </button>
                      <button type="button" className="ghost" onClick={clearAll}>
                        Discard and start again
                      </button>
                    </div>
                    <p className="hint">
                      Until you confirm, nothing can be saved to History. Confirming saves nothing
                      by itself either — it unlocks the Save button in the split panel.
                    </p>
                  </div>
                )}
              </>
            }
            onClear={clearAll}
          />
          <Households
            rows={rows}
            policy={policy}
            priorDate={bill.submeterPriorDate}
            onChange={(r) => (setRows(r), setSaved(false))}
            onPolicyChange={setPolicy}
          />
          <CommonMeters
            rows={commonRows}
            households={rows}
            policy={commonPolicy}
            priorDate={bill.submeterPriorDate}
            onChange={(r) => (setCommonRows(r), setSaved(false))}
            onPolicyChange={setCommonPolicy}
          />
        </div>

        <aside className="shell-aside">
          <SplitPanel
            result={result}
            issues={issues}
            billingMonth={month}
            saved={saved}
            onSave={saveCycle}
            note={scanNote}
            blocked={
              awaitingConfirm
                ? 'These figures were read off a bill and nobody has confirmed them yet.'
                : undefined
            }
            crossCheck={
              <CrossCheck
                result={result}
                printedPayable={bill.printedPayable}
                fromBill={anyMarks(read)}
              />
            }
            hideWarning={isCrossCheckWarning}
          />
        </aside>
      </main>

      <div className="page shell-wide">
        {result && <Breakdown result={result} />}

        <History
          store={store}
          cycles={cycles}
          onLoad={(c) => apply(c, false)}
          onContinue={(c) => apply(c, true)}
          onChanged={() => setCycles(store.list())}
          totalsFor={totalsFor}
          scanIds={scanIds}
          onViewScan={(id) => void showScan(id)}
          onForgetScan={(id) => void forgetCycle(id)}
        />
      </div>

      <Footer />

      <MobileBar result={result} />
    </div>
  );
}

function compute(
  bill: BillFields,
  rows: HouseholdRow[],
  commonRows: CommonMeterRow[],
  policy: ResidualPolicy,
  commonPolicy: ResidualPolicy,
): { result: SplitResult | null; issues: string[] } {
  const officialBill = toOfficialBill(toProviderInput(bill));
  const dates = submeterDates(bill);
  const households = toHouseholds(rows, dates);
  const options: SplitOptions = {
    residualPolicy: policy,
    commonMeters: toCommonMeters(commonRows, dates),
    commonPolicy,
  };
  const issues = validate(officialBill, households, options);
  if (issues.length) return { result: null, issues };
  try {
    return { result: split(officialBill, households, options), issues: [] };
  } catch (e) {
    return { result: null, issues: [(e as Error).message] };
  }
}

function totalsFor(cycle: SavedCycle) {
  try {
    const { bill, households, options } = toEngineInputs(cycle);
    const r = split(bill, households, options);
    return { units: r.officialUnits, payable: r.payable };
  } catch {
    return null;
  }
}
