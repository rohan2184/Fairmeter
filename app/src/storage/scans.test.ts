import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createNullScanStore, createScanStore, type ScanPage } from './scans';

/**
 * E4.1 — the image store (D-19, D-28).
 *
 * Run against a real IndexedDB implementation rather than a hand-written fake:
 * the things that can go wrong here are transactional (a write that resolves
 * but never commits, a delete that leaves the key) and a fake of my own design
 * would be a fake of what I already believe.
 */

const page = (name: string, byte: number, length = 16): ScanPage => ({
  name,
  kind: 'jpeg',
  bytes: new Uint8Array(length).fill(byte),
});

const front = page('front.jpg', 0x11);
const back = page('back.jpg', 0x22);

describe('scan store', () => {
  beforeEach(async () => {
    // fake-indexeddb keeps one database per process; clear it between cases so
    // no test depends on another having run.
    const store = createScanStore();
    for (const id of await store.ids()) await store.remove(id);
  });

  it('keeps both sides of the bill, byte for byte, in the order given', async () => {
    const store = createScanStore();
    expect(await store.put('cycle-1', [front, back])).toEqual({ ok: true });

    const pages = await store.get('cycle-1');
    expect(pages.map((p) => p.name)).toEqual(['front.jpg', 'back.jpg']);
    expect(Array.from(pages[0].bytes)).toEqual(Array.from(front.bytes));
    expect(Array.from(pages[1].bytes)).toEqual(Array.from(back.bytes));
    expect(pages[1].kind).toBe('jpeg');
  });

  it('has no scan for a cycle that never had one, and calls that normal', async () => {
    const store = createScanStore();
    await expect(store.get('never-uploaded')).resolves.toEqual([]);
    expect(await store.ids()).not.toContain('never-uploaded');
  });

  it('deleting the cycle deletes the image', async () => {
    const store = createScanStore();
    await store.put('cycle-2', [front]);
    expect(await store.ids()).toContain('cycle-2');

    await store.remove('cycle-2');

    expect(await store.get('cycle-2')).toEqual([]);
    expect(await store.ids()).not.toContain('cycle-2');
  });

  it('removing a scan that is not there is silent', async () => {
    await expect(createScanStore().remove('nothing-here')).resolves.toBeUndefined();
  });

  it('lists exactly the cycles that have a scan', async () => {
    const store = createScanStore();
    await store.put('a', [front]);
    await store.put('b', [front, back]);
    expect((await store.ids()).sort()).toEqual(['a', 'b']);
  });

  it('re-uploading replaces the scan rather than accumulating pages', async () => {
    const store = createScanStore();
    await store.put('cycle-3', [front, back]);
    await store.put('cycle-3', [page('rescan.pdf', 0x33)]);

    const pages = await store.get('cycle-3');
    expect(pages).toHaveLength(1);
    expect(pages[0].name).toBe('rescan.pdf');
  });

  it('storing nothing is a success, not an empty record', async () => {
    const store = createScanStore();
    expect(await store.put('cycle-4', [])).toEqual({ ok: true });
    expect(await store.ids()).not.toContain('cycle-4');
  });

  it('reports a write it could not do instead of throwing it (D-28)', async () => {
    const store = createNullScanStore();
    const result = await store.put('cycle-5', [front]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/cycle itself is saved/i);
  });

  it('degrades to "no scan" when storage cannot be reached at all', async () => {
    const store = createNullScanStore();
    await expect(store.get('cycle-5')).resolves.toEqual([]);
    await expect(store.ids()).resolves.toEqual([]);
    await expect(store.remove('cycle-5')).resolves.toBeUndefined();
  });
});
