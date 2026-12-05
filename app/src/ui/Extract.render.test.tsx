// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { parseCandidateJson } from '../extract/candidate';
import { REFERENCE_FIXTURE } from '../extract/fixtures';
import { LIMITS, fail, type ExtractResult } from '../extract/types';

/**
 * The checkpoints of E3.1–E3.4, driven through the real app in jsdom.
 *
 * Every one of them is a statement about what happens when the model is WRONG
 * or the network is, because that is what D-18 is for. The happy path is one
 * test here; the other seven are about a rejected file, a dead call, a
 * corrupted rate and an unconfirmed candidate.
 *
 * `fetch` is stubbed throughout. A test that reached the real endpoint would be
 * a paid call, and several of these assert that NO call was made at all.
 */

let container: HTMLDivElement;
let root: Root;
const errors: unknown[] = [];

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.scrollTo = () => {};
  errors.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args[0]));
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

const buttons = () => [...container.querySelectorAll('button')];
const button = (label: string) => {
  const b = buttons().find((x) => x.textContent?.includes(label));
  if (!b)
    throw new Error(
      `No button matching "${label}". Buttons: ${buttons().map((x) => x.textContent).join(' | ')}`,
    );
  return b;
};
const click = (label: string) =>
  act(() => button(label).dispatchEvent(new MouseEvent('click', { bubbles: true })));

/** The label element wrapping a field, found by the text of its own label. */
const fieldByLabel = (label: string): HTMLLabelElement => {
  const found = [...container.querySelectorAll('label.field')].find((l) =>
    l.querySelector('.field-label')?.textContent?.startsWith(label),
  );
  if (!found) throw new Error(`No field labelled "${label}".`);
  return found as HTMLLabelElement;
};

const inputOf = (label: string) => fieldByLabel(label).querySelector('input')!;

/** Types into a controlled React input the way the browser would. */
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
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

const file = (bytes: Uint8Array, name: string, type: string) =>
  new File([bytes as BlobPart], name, { type });

/** Puts files on the picker and fires the change React is listening for. */
async function choose(...files: File[]) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: Object.assign(files, {
      item: (i: number) => files[i] ?? null,
    }) as unknown as FileList,
  });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/**
 * A response built by running a model answer through the REAL parser, so these
 * tests exercise the same code the Lambda does rather than a hand-written
 * candidate that cannot be wrong in the ways a real one is.
 */
function candidateFor(overrides: Record<string, unknown> = {}): ExtractResult {
  const { expected } = REFERENCE_FIXTURE;
  const { providerId, planId, rates, ...scalars } = expected;
  const answer = {
    ...scalars,
    document: { utility: 'Torrent Power Limited' },
    rates: { ...rates },
    ...overrides,
  };
  return parseCandidateJson(JSON.stringify(answer), providerId, planId);
}

/** A stubbed endpoint. `calls` is how a test asserts nothing was sent. */
function server(result: ExtractResult | (() => Promise<never>)) {
  const calls: unknown[] = [];
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push(init?.body);
    if (typeof result === 'function') return result();
    return new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 422,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  return { calls };
}

/**
 * What is actually in the cycle store. Keyed explicitly rather than by counting
 * `localStorage` entries: the theme preference lives there too, and "nothing
 * was saved" is a claim about CYCLES, not about the whole browser.
 */
const CYCLES_KEY = 'bill-split.cycles.v1';
const savedCycles = (): unknown[] => {
  const raw = localStorage.getItem(CYCLES_KEY);
  return raw === null ? [] : (JSON.parse(raw) as unknown[]);
};

describe('E3.1 — the upload control', () => {
  it('asks for both sides of the bill, because the rates are on the back', () => {
    mount();
    expect(text()).toMatch(/both sides/i);
    expect(text()).toContain('tariff table on the back');
  });

  it('never sends a file the bytes say is not a bill', async () => {
    const { calls } = server(candidateFor());
    mount();
    // A ZIP calling itself a PDF — the cheap version, and the one that must
    // not cost a paid call to discover.
    await choose(file(ZIP_BYTES, 'bill.pdf', 'application/pdf'));
    expect(text()).toContain('not a PDF, a JPEG or a PNG');
    expect(calls).toHaveLength(0);
    // And there is nothing to send, so the button cannot be pressed either.
    expect(button('Read the bill').disabled).toBe(true);
  });

  it('never sends a file over the size cap', async () => {
    const { calls } = server(candidateFor());
    mount();
    const huge = new Uint8Array(LIMITS.maxBytes + 1024);
    huge.set(PDF_BYTES);
    await choose(file(huge, 'scan.pdf', 'application/pdf'));
    expect(text()).toContain('over the');
    expect(calls).toHaveLength(0);
  });

  it('takes two files, names them front and back, and sends both in one call', async () => {
    const { calls } = server(candidateFor());
    mount();
    await choose(
      file(PDF_BYTES, 'front.pdf', 'application/pdf'),
      file(PDF_BYTES, 'back.pdf', 'application/pdf'),
    );
    expect(text()).toContain('Front — front.pdf');
    expect(text()).toContain('Back — back.pdf');

    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(calls).toHaveLength(1);
    const sent = JSON.parse(calls[0] as string) as { documents: unknown[] };
    expect(sent.documents).toHaveLength(2);
  });

  it('leaves the form exactly as it was when the call fails, and still typeable', async () => {
    server(fail('unreadable', 'Nothing on this page could be read as a bill.'));
    mount();

    // Something typed BEFORE the upload. It must survive the failure.
    type(inputOf('Present reading'), '1936');
    expect(inputOf('Present reading').value).toBe('1936');

    await choose(file(PDF_BYTES, 'blurry.jpg', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(text()).toContain('Nothing on this page could be read');
    expect(text()).toContain('Nothing in the form was changed');
    expect(inputOf('Present reading').value).toBe('1936');

    // Still an ordinary field afterwards.
    type(inputOf('Present reading'), '1940');
    expect(inputOf('Present reading').value).toBe('1940');
  });

  it('offers a way out while a call is in flight rather than a bare spinner', async () => {
    let release: (v: Response) => void = () => {};
    const fetcher = vi.fn(
      () => new Promise<Response>((resolve) => { release = resolve; }),
    );
    vi.stubGlobal('fetch', fetcher);
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(text()).toContain('Reading the bill…');
    const cancel = button('Cancel');
    expect(cancel).toBeDefined();

    act(() => cancel.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(text()).not.toContain('Reading the bill…');

    // The abandoned answer arrives late and must not touch the form.
    await act(async () => {
      release(
        new Response(JSON.stringify(candidateFor()), {
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    expect(inputOf('Present reading').value).toBe('');
  });
});

describe('E3.2 — read, not typed', () => {
  const read = async () => {
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

  it('puts the values in the ordinary fields, flagged as read', async () => {
    server(candidateFor());
    await read();
    expect(inputOf('Present reading').value).toBe('1936');
    expect(fieldByLabel('Present reading').querySelector('.from-bill')).not.toBeNull();
  });

  it('leaves every extracted field editable', async () => {
    server(candidateFor());
    await read();
    const marked = [...container.querySelectorAll('label.field-read input')];
    expect(marked.length).toBeGreaterThan(0);
    for (const input of marked) {
      expect((input as HTMLInputElement).disabled).toBe(false);
      expect((input as HTMLInputElement).readOnly).toBe(false);
    }
  });

  it('keeps the flag across a re-render, and loses it on an edit', async () => {
    server(candidateFor());
    await read();
    expect(fieldByLabel('Present reading').querySelector('.from-bill')).not.toBeNull();

    // A re-render caused by an unrelated field. The flag is not per-render state.
    type(inputOf('Previous reading'), '1775');
    expect(fieldByLabel('Present reading').querySelector('.from-bill')).not.toBeNull();

    // The field itself. Now the value is the owner's and the flag is a lie.
    type(inputOf('Present reading'), '1937');
    expect(fieldByLabel('Present reading').querySelector('.from-bill')).toBeNull();
    expect(inputOf('Present reading').value).toBe('1937');
  });

  it('does not flag a field the model could not read', async () => {
    // `officialPresent` absent from the answer: left empty for the owner (D-22).
    server(candidateFor({ officialPresent: '' }));
    await read();
    expect(inputOf('Present reading').value).toBe('');
    expect(fieldByLabel('Present reading').querySelector('.from-bill')).toBeNull();
  });
});

describe('E3.3 — the cross-check, stated in rupees', () => {
  it('says the totals agree when the read was right', async () => {
    server(candidateFor());
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // The starting form already has an unmetered household holding the whole
    // bill, so a result exists the moment the readings land.
    expect(text()).toContain('exactly the amount printed on the bill');
  });

  it('states the disagreement as a figure when one rate is corrupted', async () => {
    const { expected } = REFERENCE_FIXTURE;
    // The tariff-table misread: a plausible rate, right magnitude, wrong row.
    server(candidateFor({ rates: { ...expected.rates, energy: '3.20' } }));
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const crosscheck = container.querySelector('.crosscheck.bad');
    expect(crosscheck).not.toBeNull();
    // A figure in rupees, not an icon and not a sentence in a warnings list.
    expect(crosscheck!.querySelector('.crosscheck-figure')!.textContent).toMatch(/^₹[\d,]+\.\d\d$/);
    expect(crosscheck!.textContent).toContain('less than the bill says');

    // And the field that caused it is still the owner's to fix.
    const energy = fieldByLabel('Energy').querySelector('input') as HTMLInputElement;
    expect(energy.disabled).toBe(false);
    type(energy, expected.rates.energy);
    expect(container.querySelector('.crosscheck.bad')).toBeNull();
    expect(text()).toContain('exactly the amount printed on the bill');
  });

  it('does not repeat itself — the engine warning is shown once, properly', async () => {
    const { expected } = REFERENCE_FIXTURE;
    server(candidateFor({ rates: { ...expected.rates, energy: '3.20' } }));
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // The engine's own prose version is filtered out where CrossCheck renders.
    const warnings = [...container.querySelectorAll('.warnings li')].map((l) => l.textContent ?? '');
    expect(warnings.filter((w) => w.startsWith('Computed total '))).toHaveLength(0);
  });
});

describe('E3.4 — nothing is saved until a person confirms', () => {
  const readOne = async () => {
    server(candidateFor());
    mount();
    await choose(file(PDF_BYTES, 'bill.pdf', 'application/pdf'));
    await act(async () => {
      button('Read the bill').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

  it('writes nothing to storage on extraction alone', async () => {
    await readOne();
    expect(savedCycles()).toHaveLength(0);
  });

  it('refuses to save while a candidate is unconfirmed, and says why', async () => {
    await readOne();
    expect(text()).toContain('Check these against the bill');
    const save = button('Save this cycle');
    expect(save.disabled).toBe(true);
    // The gate is not the disabled attribute: pressing it anyway writes nothing.
    act(() => save.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(savedCycles()).toHaveLength(0);
  });

  it('writes exactly one cycle once the figures are confirmed and saved', async () => {
    await readOne();
    click('These match the bill');
    expect(text()).not.toContain('Check these against the bill');

    click('Save this cycle');
    expect(savedCycles()).toHaveLength(1);
  });

  it('discards the candidate without writing anything', async () => {
    await readOne();
    click('Discard and start again');
    expect(savedCycles()).toHaveLength(0);
    expect(inputOf('Present reading').value).toBe('');
    expect(container.querySelector('.from-bill')).toBeNull();
  });
});
