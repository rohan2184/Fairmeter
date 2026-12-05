// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { parseCandidateJson } from '../extract/candidate';
import { REFERENCE_FIXTURE } from '../extract/fixtures';
import type { ExtractResult } from '../extract/types';
import { createLocalStore } from '../storage/localStore';
import { createScanStore } from '../storage/scans';
import type { SavedCycle } from '../storage/types';

/**
 * The checkpoints of E4.1–E4.3, driven through the real app (D-19, D-28).
 *
 * `fake-indexeddb/auto` is imported FIRST and deliberately: `App` picks its scan
 * store at module load, and the point of these tests is the path a browser with
 * real IndexedDB takes. The sibling file `Extract.render.test.tsx` imports no
 * such thing and so exercises the other half of D-19 — an app with nowhere to
 * put a scan must behave identically, and it does, because every one of those
 * 17 tests still passes.
 */

let container: HTMLDivElement;
let root: Root;
const errors: unknown[] = [];

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.scrollTo = () => {};
  errors.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args[0]));
  const store = createScanStore();
  for (const id of await store.ids()) await store.remove(id);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = () => act(() => root.render(<App />));
const text = () => container.textContent ?? '';
/**
 * Lets the store finish and React re-render.
 *
 * A macrotask, not just a microtask: IndexedDB delivers its results through
 * events, so a `put` that has resolved in the store is still one turn of the
 * loop away from the state it sets.
 */
const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const buttons = () => [...container.querySelectorAll('button')];
const find = (label: string) => buttons().find((x) => x.textContent?.includes(label));
const button = (label: string) => {
  const b = find(label);
  if (!b)
    throw new Error(
      `No button matching "${label}". Buttons: ${buttons().map((x) => x.textContent).join(' | ')}`,
    );
  return b;
};
const click = (label: string) =>
  act(async () => {
    button(label).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

const fieldByLabel = (label: string): HTMLLabelElement => {
  const found = [...container.querySelectorAll('label.field')].find((l) =>
    l.querySelector('.field-label')?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`No field labelled "${label}".`);
  return found as HTMLLabelElement;
};
const inputOf = (label: string) => fieldByLabel(label).querySelector('input')!;

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25]);
const BACK_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x99]);

const file = (bytes: Uint8Array, name: string) =>
  new File([bytes as BlobPart], name, { type: 'application/pdf' });

async function choose(...files: File[]) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: Object.assign(files, { item: (i: number) => files[i] ?? null }) as unknown as FileList,
  });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function candidateFor(): ExtractResult {
  const { expected } = REFERENCE_FIXTURE;
  const { providerId, planId, rates, ...scalars } = expected;
  return parseCandidateJson(
    JSON.stringify({ ...scalars, document: { utility: 'Torrent Power Limited' }, rates }),
    providerId,
    planId,
  );
}

function server() {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(candidateFor()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
}

const CYCLES_KEY = 'bill-split.cycles.v1';
const savedCycles = (): SavedCycle[] => {
  const raw = localStorage.getItem(CYCLES_KEY);
  return raw === null ? [] : (JSON.parse(raw) as SavedCycle[]);
};

/** Upload both sides, confirm the figures, save. The whole E3→E4 path. */
async function uploadAndSave() {
  server();
  mount();
  await flush();
  await choose(file(PDF_BYTES, 'front.pdf'), file(BACK_BYTES, 'back.pdf'));
  await act(async () => {
    button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await click('These match the bill');
  await click('Save this cycle');
  await flush();
  return savedCycles()[0].id;
}

describe('E4.1 — the scan is kept beside the cycle it produced', () => {
  it('stores both sides of the bill, as sent, under the saved cycle id', async () => {
    const id = await uploadAndSave();

    const pages = await createScanStore().get(id);
    expect(pages.map((p) => p.name)).toEqual(['front.pdf', 'back.pdf']);
    // Byte for byte: a receipt that differs from what was read is not a receipt.
    expect(Array.from(pages[0].bytes)).toEqual(Array.from(PDF_BYTES));
    expect(Array.from(pages[1].bytes)).toEqual(Array.from(BACK_BYTES));
    expect(pages[0].kind).toBe('pdf');
  });

  it('stores nothing for a cycle that was typed in', async () => {
    mount();
    await flush();
    type(inputOf('Previous reading'), '1775');
    type(inputOf('Present reading'), '1936');
    await click('Save this cycle');
    await flush();

    expect(savedCycles()).toHaveLength(1);
    expect(await createScanStore().ids()).toEqual([]);
  });

  it('deleting the cycle deletes the image', async () => {
    const id = await uploadAndSave();
    expect(await createScanStore().ids()).toContain(id);

    vi.stubGlobal('confirm', () => true);
    await click('Delete');
    await flush();

    expect(savedCycles()).toHaveLength(0);
    expect(await createScanStore().get(id)).toEqual([]);
    expect(await createScanStore().ids()).not.toContain(id);
  });

  it('saves the cycle anyway when the scan cannot be written, and says so (D-28)', async () => {
    server();
    mount();
    await flush();
    await choose(file(PDF_BYTES, 'front.pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await click('These match the bill');

    // A browser that will not open a database at all: a private window, or site
    // storage switched off. The commonest real failure, and not an error.
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('storage is blocked');
      },
    });

    await click('Save this cycle');
    await flush();

    expect(savedCycles()).toHaveLength(1);
    expect(text()).toContain('not keeping the scan');
    expect(text()).toContain('The cycle itself is saved');
    expect(errors).toEqual([]);
  });
});

describe('E4.2 — history is unbothered when the scan is not there', () => {
  it('renders normally with the image store empty — no error, no empty frame', async () => {
    mount();
    await flush();
    type(inputOf('Previous reading'), '1775');
    type(inputOf('Present reading'), '1936');
    await click('Save this cycle');
    await flush();

    // The row is there and complete.
    expect(container.querySelectorAll('table.history tbody tr')).toHaveLength(1);
    expect(text()).toContain('Start next cycle');
    // And nothing stands where a scan would be.
    expect(find('View scan')).toBeUndefined();
    expect(find('Remove scan')).toBeUndefined();
    expect(errors).toEqual([]);
  });

  it('offers the scan on the cycle that has one', async () => {
    await uploadAndSave();
    expect(find('View scan')).toBeDefined();
    expect(find('Remove scan')).toBeDefined();
  });

  it('opens the stored pages when asked', async () => {
    await uploadAndSave();
    const opened: string[] = [];
    vi.stubGlobal('open', (url: string) => (opened.push(url), {}));
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: (b: Blob) => `blob:${b.type}`,
      revokeObjectURL: () => {},
    });

    await click('View scan');
    await flush();

    // Both sides, front first — the rates are on the back, so one page is not
    // the receipt for a bill this app read rates off.
    expect(opened).toEqual(['blob:application/pdf', 'blob:application/pdf']);
  });

  it('removes the scan on its own and keeps the figures (D-28)', async () => {
    const id = await uploadAndSave();
    vi.stubGlobal('confirm', () => true);

    await click('Remove scan');
    await flush();

    expect(await createScanStore().get(id)).toEqual([]);
    expect(savedCycles()).toHaveLength(1);
    expect(container.querySelectorAll('table.history tbody tr')).toHaveLength(1);
    expect(find('View scan')).toBeUndefined();
  });
});

describe('E4.3 — the export stays text, and loses the scan', () => {
  it('carries no image and no image key, even for a cycle that has a scan', async () => {
    const id = await uploadAndSave();
    expect(await createScanStore().get(id)).toHaveLength(2);

    const json = createLocalStore().exportAll();

    expect(json).not.toMatch(/scan|image|bytes|base64/i);
    // The PDF header, which is what a leaked page would start with either raw
    // or base64-encoded ("JVBERi0" is `%PDF-` in base64).
    expect(json).not.toContain('%PDF-');
    expect(json).not.toContain('JVBERi0');
    // And it is still JSON with the figures in it.
    const parsed = JSON.parse(json) as { cycles: SavedCycle[] };
    expect(parsed.cycles).toHaveLength(1);
    expect(parsed.cycles[0].bill.officialMeter.present).toBe(1936);
  });

  it('re-imports an export made with images, and the cycle arrives without its scan', async () => {
    const id = await uploadAndSave();
    const json = createLocalStore().exportAll();

    // Somewhere else: a cleared browser, a different device. The figures are
    // the record and they travel; the receipt does not (D-19).
    localStorage.clear();
    for (const existing of await createScanStore().ids()) await createScanStore().remove(existing);

    const elsewhere = createLocalStore();
    expect(elsewhere.importAll(json, 'replace')).toBe(1);
    expect(elsewhere.list()[0].id).toBe(id);
    expect(await createScanStore().get(id)).toEqual([]);
  });
});
