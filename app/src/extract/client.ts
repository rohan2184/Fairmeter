import { sniff } from './sniff';
import {
  LIMITS,
  fail,
  type DocumentKind,
  type ExtractDocument,
  type ExtractRequest,
  type ExtractResult,
} from './types';

/**
 * The browser half of the extraction call (E3.1).
 *
 * It does three things and no more: check each file, encode it, and post one
 * request. It computes no money and interprets no bill — the candidate that
 * comes back goes into the form, and the engine recomputes from it exactly as
 * from typed strings (D-18).
 *
 * `fetch` is a parameter rather than a global so a test can prove the negative
 * that matters: a rejected file NEVER REACHES THE NETWORK. A spy that fails the
 * test by being called is the only way to assert that without a server.
 */

/** Same-origin, behind the existing distribution — no CORS, no host (D-15, D-17). */
export const ENDPOINT = '/api/extract';

export type Fetcher = typeof fetch;

/** What the picker offers. The bytes still decide; this only filters the dialog. */
export const ACCEPT = 'application/pdf,image/jpeg,image/png';

/**
 * A file the owner chose, once it has been looked at.
 *
 * `kind` comes from the magic bytes, never the extension — the SAME sniffer the
 * Lambda's gate runs, imported from the shared half so the two cannot drift
 * (D-20). `bytes` is what will actually be sent, which is not necessarily what
 * was picked: an oversized photograph is downscaled rather than refused (D-27).
 */
export interface CheckedFile {
  name: string;
  kind: DocumentKind;
  bytes: Uint8Array;
  /** Set when the file was downscaled, so the UI can say so rather than hide it. */
  originalBytes?: number;
}

export type CheckResult =
  | { ok: true; file: CheckedFile }
  | { ok: false; reason: string };

const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

/**
 * Base64 without a data: URL and without a FileReader.
 *
 * Chunked because `String.fromCharCode(...bytes)` on a five-megabyte photograph
 * is an argument list long enough to overflow the call stack — a failure that
 * appears only on large files, which is to say only on real ones.
 */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/**
 * How a file gets smaller when it is over the cap.
 *
 * Injected, and absent by default, because a canvas belongs to the browser and
 * this module is tested without one. `downscale.ts` supplies the real one; when
 * nothing is supplied an oversized file is simply refused, which is the old
 * behaviour and never a silent pass.
 */
export type Shrinker = (bytes: Uint8Array, kind: DocumentKind, limit: number) => Promise<Uint8Array>;

/**
 * Everything that happens to one file before it is allowed near the network.
 *
 * The order is deliberate: sniff first, then size. A file that is not a bill at
 * all should be named as such whatever its size, and the sniff costs the first
 * eight bytes.
 */
export async function checkFile(file: File, shrink?: Shrinker): Promise<CheckResult> {
  const original = new Uint8Array(await file.arrayBuffer());
  if (original.length === 0) return { ok: false, reason: `${file.name} is empty.` };

  const kind = sniff(original);
  if (!kind)
    return {
      ok: false,
      reason:
        `${file.name} is not a PDF, a JPEG or a PNG. A photograph of the bill, or the PDF ` +
        'the utility emailed, both work.',
    };

  if (original.length <= LIMITS.maxBytes)
    return { ok: true, file: { name: file.name, kind, bytes: original } };

  // Over the cap. A PDF cannot be downscaled without re-rendering it, and an
  // 8 MB PDF from a utility is not the case this exists for, so only images are
  // rescued (D-27).
  if (kind === 'pdf' || !shrink)
    return {
      ok: false,
      reason:
        `${file.name} is ${mb(original.length)} MB, over the ${mb(LIMITS.maxBytes)} MB limit ` +
        'for one file.',
    };

  const smaller = await shrink(original, kind, LIMITS.maxBytes);
  if (smaller.length > LIMITS.maxBytes)
    return {
      ok: false,
      reason:
        `${file.name} is ${mb(original.length)} MB and could not be brought under the ` +
        `${mb(LIMITS.maxBytes)} MB limit. Try photographing it again at a lower resolution.`,
    };

  return {
    ok: true,
    file: { name: file.name, kind, bytes: smaller, originalBytes: original.length },
  };
}

/** The request cap, across the pair. Checked here so the upload is never spent. */
export function checkTotal(files: CheckedFile[]): string | null {
  if (files.length > LIMITS.maxDocuments)
    return `A bill has two sides, so at most ${LIMITS.maxDocuments} files can be sent at once.`;
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  if (total > LIMITS.maxTotalBytes)
    return (
      `Those files come to ${mb(total)} MB together, over the ${mb(LIMITS.maxTotalBytes)} MB ` +
      'limit for one upload.'
    );
  return null;
}

const document = (file: CheckedFile): ExtractDocument => ({
  data: toBase64(file.bytes),
  // Advisory, and the server knows it: it sniffs these bytes itself and
  // believes that instead (D-20). Sending what we saw is still worth doing —
  // a disagreement is a signal, and the server is the one that acts on it.
  declaredType: { pdf: 'application/pdf', jpeg: 'image/jpeg', png: 'image/png' }[file.kind],
});

/**
 * Post one request and return what came back, as a result rather than a throw.
 *
 * Every failure here is an `ExtractResult` with a named code, because the
 * caller is a form the owner is standing in front of and "the app crashed" is
 * not one of the things they can do something about. A failed call must leave
 * the form exactly as it was (E3.1).
 */
export async function extract(
  files: CheckedFile[],
  providerId: string,
  planId: string,
  fetcher: Fetcher = fetch,
): Promise<ExtractResult> {
  if (files.length === 0) return fail('empty', 'No bill was uploaded.');
  const tooMuch = checkTotal(files);
  if (tooMuch) return fail('too-large', tooMuch);

  const request: ExtractRequest = { providerId, planId, documents: files.map(document) };

  let response: Response;
  try {
    response = await fetcher(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
  } catch {
    // Offline, or the request never arrived. Nothing about the bill is in this
    // message because nothing about the bill is known.
    return fail(
      'internal',
      'The bill could not be sent — check the connection and try again, or type it in.',
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fail(
      response.status === 429 ? 'rate-limited' : 'internal',
      'The reader answered with something this app could not read. Type the bill in, or try again.',
    );
  }

  // The Lambda's own taxonomy comes back intact, statuses included, which is
  // the whole point of both ends importing `types.ts`. Anything that is not
  // that shape is treated as an unknown failure rather than trusted.
  if (isResult(body)) return body;
  return fail('internal', 'The reader answered with something this app could not read.');
}

const isResult = (v: unknown): v is ExtractResult =>
  typeof v === 'object' && v !== null && typeof (v as { ok?: unknown }).ok === 'boolean';
