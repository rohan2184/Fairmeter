import type { DocumentKind } from '../extract/types';

/**
 * The scan store (D-19, D-28, E4.1).
 *
 * A SECOND store, alongside `CycleStore` and deliberately not part of it. It
 * holds only the uploaded bill, keyed by the id of the cycle that upload
 * produced, and it lives in IndexedDB because localStorage is a string map with
 * a five-megabyte ceiling and a photograph is neither.
 *
 * Two rules from D-28 shape the whole interface:
 *
 * - **The scan is a receipt, the figures are the record.** Nothing here may
 *   stop a cycle being saved, so `put` REPORTS failure rather than throwing it,
 *   and every read degrades to "no scan" rather than to an error. A cleared
 *   browser, a different device and a private window are normal conditions on
 *   the phones this app runs on, not faults.
 * - **What is stored is what was SENT** — the downscaled copy when a photograph
 *   was over D-27's per-file cap, not the camera's original. Evidence about a
 *   read should be the thing the model was shown.
 *
 * Nothing under `engine/` may import this, as with every other storage module
 * (D-18); `extract/purity.test.ts` is what enforces that.
 */

/** One side of the bill, exactly as it went up the wire. */
export interface ScanPage {
  name: string;
  kind: DocumentKind;
  bytes: Uint8Array;
}

/**
 * Why a scan could not be kept — a sentence for the owner, never an exception.
 * The cycle is saved either way (D-28).
 */
export type ScanWrite = { ok: true } | { ok: false; reason: string };

export interface ScanStore {
  /** Front first, as uploaded. Replaces anything already held for that cycle. */
  put(cycleId: string, pages: ScanPage[]): Promise<ScanWrite>;
  /** The pages, or `[]` when there is no scan — which is normal, not an error. */
  get(cycleId: string): Promise<ScanPage[]>;
  /** Which cycles have a scan, so History can ask without loading megabytes. */
  ids(): Promise<string[]>;
  /** Removes the scan and nothing else. Silent when there was none. */
  remove(cycleId: string): Promise<void>;
}

const DB = 'fairmeter-scans';
const STORE = 'scans';
const VERSION = 1;

interface ScanRecord {
  cycleId: string;
  pages: ScanPage[];
}

const unavailable =
  'This browser is not keeping the scan — private windows and blocked site storage do that. ' +
  'The cycle itself is saved.';

const full =
  'There was no room left in this browser to keep the scan. The cycle itself is saved — ' +
  'remove a scan from an older cycle in History if you want to keep this one.';

/** Promise-wraps one IndexedDB request. The API is events; everything else is not. */
function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // `indexedDB` is absent in a worker-less jsdom and can throw on access in a
    // locked-down browser, which is why every caller below is inside a try.
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE))
        req.result.createObjectStore(STORE, { keyPath: 'cycleId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened'));
    req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });
}

/**
 * The real store. Every method is a `try` around the whole transaction: the
 * point of this module is that a storage failure is reportable, not fatal.
 */
export function createScanStore(): ScanStore {
  const withStore = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => Promise<T>) => {
    const db = await open();
    try {
      const tx = db.transaction(STORE, mode);
      const out = await fn(tx.objectStore(STORE));
      // Writes are only real once the transaction commits; a quota failure
      // surfaces HERE and not on the request, which is why `put` waits for it.
      if (mode === 'readwrite')
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
      return out;
    } finally {
      db.close();
    }
  };

  return {
    async put(cycleId, pages) {
      if (pages.length === 0) return { ok: true };
      try {
        const record: ScanRecord = { cycleId, pages };
        await withStore('readwrite', (s) => request(s.put(record)));
        return { ok: true };
      } catch (e) {
        // A quota failure is the one worth naming: it has a fix the owner can
        // carry out, which is the test every message in this app has to pass.
        const quota = (e as DOMException)?.name === 'QuotaExceededError';
        return { ok: false, reason: quota ? full : unavailable };
      }
    },

    async get(cycleId) {
      try {
        const record = await withStore('readonly', (s) =>
          request<ScanRecord | undefined>(s.get(cycleId)),
        );
        return record?.pages ?? [];
      } catch {
        return [];
      }
    },

    async ids() {
      try {
        const keys = await withStore('readonly', (s) => request(s.getAllKeys()));
        return keys.map(String);
      } catch {
        return [];
      }
    },

    async remove(cycleId) {
      try {
        await withStore('readwrite', (s) => request(s.delete(cycleId)));
      } catch {
        // Nothing to tell the owner: they asked for it gone and it is not here.
      }
    },
  };
}

/**
 * A store that keeps nothing and says so.
 *
 * For tests that need History to behave with no scans in it (E4.2), and for any
 * environment with no IndexedDB at all — the app must render exactly the same
 * either way, because a missing scan is normal (D-19).
 */
export function createNullScanStore(): ScanStore {
  return {
    put: async () => ({ ok: false, reason: unavailable }),
    get: async () => [],
    ids: async () => [],
    remove: async () => {},
  };
}

/** Whether this browser has IndexedDB at all. Access alone can throw. */
export function scanStorageAvailable(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

/** What the app uses: the real store where there is one, the null store where there is not. */
export const defaultScanStore = (): ScanStore =>
  scanStorageAvailable() ? createScanStore() : createNullScanStore();
