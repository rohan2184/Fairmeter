import { useRef } from 'react';
import { formatRupees } from '../engine/money';
import type { CycleStore, SavedCycle } from '../storage/types';

interface Props {
  store: CycleStore;
  cycles: SavedCycle[];
  onLoad: (cycle: SavedCycle) => void;
  onContinue: (cycle: SavedCycle) => void;
  onChanged: () => void;
  totalsFor: (cycle: SavedCycle) => { units: number; payable: number } | null;
  /**
   * Ids of the cycles that have a scan (E4.2). Ids rather than the images: a
   * history of a year of bills is a hundred megabytes, and none of it is needed
   * to draw a table. A cycle whose id is absent simply has no scan row — which
   * is the normal case on a cleared browser, a different device or a private
   * window, and must look like nothing at all rather than an empty frame.
   */
  scanIds?: string[];
  onViewScan?: (cycleId: string) => void;
  /** Removes the image and keeps the figures. Also used when a cycle is deleted. */
  onForgetScan?: (cycleId: string) => void;
}

export function History({
  store,
  cycles,
  onLoad,
  onContinue,
  onChanged,
  totalsFor,
  scanIds = [],
  onViewScan,
  onForgetScan,
}: Props) {
  const hasScan = new Set(scanIds);
  const fileInput = useRef<HTMLInputElement>(null);

  const doExport = () => {
    const blob = new Blob([store.exportAll()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bill-split-history.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const doImport = async (file: File) => {
    try {
      const count = store.importAll(await file.text(), 'merge');
      onChanged();
      alert(`Imported ${count} saved cycle${count === 1 ? '' : 's'}.`);
    } catch (e) {
      alert(`Could not read that file: ${(e as Error).message}`);
    }
  };

  return (
    <section className="card print-hide">
      <div className="card-head">
        <div className="card-headings">
          <h2>History</h2>
        </div>
        <div className="card-actions row-actions">
          <button className="ghost" onClick={doExport} disabled={cycles.length === 0}>
            Export backup
          </button>
          <button className="ghost" onClick={() => fileInput.current?.click()}>
            Import
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void doImport(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {cycles.length === 0 ? (
        <p className="lede">
          Nothing saved yet. Save a cycle and the next one starts with this cycle’s present
          readings already in place.
        </p>
      ) : (
        <div className="table-scroll history-scroll">
          <table className="history">
            <thead>
              <tr>
                <th>Cycle</th>
                <th className="num">Units</th>
                <th className="num">Total</th>
                <th>Households</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cycles.map((c) => {
                const t = totalsFor(c);
                return (
                  <tr key={c.id}>
                    <td>
                      <strong>{c.label || c.bill.billingMonth || 'Untitled'}</strong>
                      <span className="hint"> saved {c.savedAt.slice(0, 10)}</span>
                    </td>
                    <td className="num" data-label="Units">
                      {t ? t.units.toFixed(0) : '—'}
                    </td>
                    <td className="num" data-label="Total">
                      {t ? `₹${formatRupees(t.payable)}` : '—'}
                    </td>
                    <td data-label="Households">{c.households.map((h) => h.name).join(', ')}</td>
                    <td className="row-actions">
                      <button className="ghost" onClick={() => onLoad(c)}>
                        Open
                      </button>
                      <button onClick={() => onContinue(c)}>Start next cycle</button>
                      {hasScan.has(c.id) && onViewScan && (
                        <button className="ghost" onClick={() => onViewScan(c.id)}>
                          View scan
                        </button>
                      )}
                      {hasScan.has(c.id) && onForgetScan && (
                        <button
                          className="ghost"
                          onClick={() => {
                            // A bill carries a name, an address and a consumer
                            // number. Dropping the image must not cost the split
                            // it produced (D-28).
                            if (confirm('Remove the scan of this bill? The figures are kept.'))
                              onForgetScan(c.id);
                          }}
                        >
                          Remove scan
                        </button>
                      )}
                      <button
                        className="ghost danger"
                        onClick={() => {
                          if (confirm(`Delete "${c.label || c.bill.billingMonth}"?`)) {
                            store.remove(c.id);
                            // The scan goes with it: a receipt outliving the
                            // record it belongs to is a leak, not an archive.
                            onForgetScan?.(c.id);
                            onChanged();
                          }
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
