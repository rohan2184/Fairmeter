import { parseCandidateJson, resolve } from '../../app/src/extract/candidate';
import { billFieldsSchema, type JsonSchema } from '../../app/src/extract/schema';
import {
  LIMITS,
  fail,
  type DocumentKind,
  type ExtractErrorCode,
  type ExtractRequest,
  type ExtractResult,
} from '../../app/src/extract/types';
import type { ProviderProfile, TariffPlan } from '../../app/src/engine/providers/types';
import type { ModelUsage } from './bedrock';
import { reviewed } from './diagnose';
import { buildLogLine, consoleSink, type LogSink } from './log';
import { extractionPrompt } from './prompt';
import { declaredKind, sniff } from '../../app/src/extract/sniff';

/**
 * The extraction Lambda (D-17, E1.1).
 *
 * Bytes and a chosen plan in, a candidate `BillFields` out. It computes no
 * money — the engine does that, in the browser, from these strings, exactly as
 * it does from typed ones (D-18).
 *
 * The model call is INJECTED rather than imported, which is what lets every
 * gate below be tested with no credential, no network and no spend. E1.2
 * supplies the real one.
 */

/** A Lambda Function URL request, narrowed to what this handler reads. */
export interface HttpEvent {
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string } };
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

/** One file that survived the gate: its bytes, and what they actually are. */
export interface GatedDocument {
  document: Uint8Array;
  kind: DocumentKind;
}

/**
 * What E1.2 implements: one Messages call, returning the raw JSON text.
 *
 * `documents` is a list in the order the browser sent them — front first — and
 * they go into a SINGLE call, because a bill's two sides are one document for
 * the purpose of reading it, and D-21 allows one call (D-27).
 */
export interface ModelReader {
  (input: {
    documents: GatedDocument[];
    provider: ProviderProfile;
    plan: TariffPlan;
    prompt: string;
    schema: JsonSchema;
  }): Promise<string>;
}

/**
 * Status codes, one per reason, because the browser distinguishes them and so
 * does anything sitting in front of this.
 *
 * `missing-field` and `back-page-missing` are 200: they are warnings on a
 * successful read, never the reason for a response.
 */
const STATUS: Record<ExtractErrorCode, number> = {
  empty: 400,
  'bad-request': 400,
  'too-large': 413,
  'unsupported-type': 415,
  'content-mismatch': 422,
  unreadable: 422,
  'wrong-provider': 422,
  'back-page-missing': 200,
  'missing-field': 200,
  'malformed-response': 502,
  'rate-limited': 429,
  internal: 500,
};

const respond = (result: ExtractResult): HttpResponse => ({
  statusCode: result.ok ? 200 : STATUS[result.error.code],
  // Same-origin through the distribution (D-17), so there is no CORS header
  // here, and adding one would be the first crack in D-15's CSP.
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(result),
});

/**
 * Bytes a base64 string decodes to, WITHOUT decoding it.
 *
 * The size cap exists to stop a large body being processed, so it has to be
 * enforceable before the large body is turned into a buffer. Four base64
 * characters are three bytes, less one per '=' of padding.
 */
export function base64Bytes(b64: string): number {
  const clean = b64.replace(/\s/g, '');
  if (clean.length === 0) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor(clean.length / 4) * 3 - padding;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type Gated =
  | { ok: true; request: ExtractRequest; documents: GatedDocument[] }
  | { ok: false; result: ExtractResult };

/**
 * Everything between the request arriving and the model being worth calling.
 *
 * Separate from the handler because it is the half with the security properties
 * in it, and a function that returns a verdict is easier to be sure of than a
 * sequence of early returns inside an async handler. Nothing here awaits
 * anything: if `gate` says no, no call was made.
 */
export function gate(event: HttpEvent): Gated {
  const no = (code: ExtractErrorCode, message: string, field?: string): Gated => ({
    ok: false,
    result: fail(code, message, field),
  });

  if ((event.requestContext?.http?.method ?? 'POST').toUpperCase() !== 'POST')
    return no('bad-request', 'A bill is uploaded with POST.');

  const raw = event.body ?? '';
  if (raw.trim() === '') return no('empty', 'No bill was uploaded.');

  // A Function URL may hand the body over base64-encoded. That envelope is the
  // gateway's, not the caller's, so it is unwrapped before anything is judged.
  let text = raw;
  if (event.isBase64Encoded) {
    try {
      text = Buffer.from(raw, 'base64').toString('utf8');
    } catch {
      return no('bad-request', 'The request body could not be decoded.');
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return no('bad-request', 'The request body was not JSON.');
  }
  if (!isRecord(parsed)) return no('bad-request', 'The request body was not an object.');

  const { providerId, planId } = parsed;
  if (typeof providerId !== 'string' || typeof planId !== 'string')
    return no('bad-request', 'The request named no tariff to read the bill against.');

  // One or two files, front first (D-27). A single `data` string is not
  // accepted: the shape changed when the bill turned out to have two sides, and
  // quietly accepting the old one would let a stale caller send half a bill and
  // get a `back-page-missing` it could do nothing about.
  const list = parsed.documents;
  if (!Array.isArray(list) || list.length === 0)
    return no('empty', 'No bill was uploaded.');
  if (list.length > LIMITS.maxDocuments)
    return no(
      'bad-request',
      `A bill has two sides, so at most ${LIMITS.maxDocuments} files can be sent at once.`,
    );

  // An unknown id is the caller's mistake, and it must not reach the model:
  // that would be a paid call that cannot produce a usable answer.
  const found = resolve(providerId, planId);
  if (!('provider' in found)) return { ok: false, result: { ok: false, error: found } };

  const documents: GatedDocument[] = [];
  const request: ExtractRequest = { providerId, planId, documents: [] };
  let total = 0;

  // Each file is judged on its own — its own size, its own magic bytes, its own
  // declaration — because that is what makes the sniff mean anything. The
  // ordinal is in the messages so "that file" is identifiable when two were
  // sent; `side` says front or back in the owner's words, not an index.
  for (const [index, entry] of list.entries()) {
    const side = list.length === 1 ? 'That file' : index === 0 ? 'The first file' : 'The second file';

    if (!isRecord(entry)) return no('bad-request', `${side} was not a file.`);
    const { data, declaredType } = entry;
    if (typeof data !== 'string' || data.trim() === '')
      return no('empty', 'No bill was uploaded.');

    // BEFORE decoding. The point of a size cap is that the oversized thing is
    // never built (D-20).
    const size = base64Bytes(data);
    if (size > LIMITS.maxBytes)
      return no(
        'too-large',
        `${side} is ${(size / 1024 / 1024).toFixed(1)} MB, over the ` +
          `${LIMITS.maxBytes / 1024 / 1024} MB limit for one file. A photograph of the bill is usually far smaller.`,
      );
    total += size;
    if (total > LIMITS.maxTotalBytes)
      return no(
        'too-large',
        `Those files come to ${(total / 1024 / 1024).toFixed(1)} MB together, over the ` +
          `${LIMITS.maxTotalBytes / 1024 / 1024} MB limit for one upload.`,
      );

    // `Buffer.from` is lenient with base64 and silently drops what it cannot
    // read, so what came out is measured as well as what went in.
    const document = new Uint8Array(Buffer.from(data, 'base64'));
    if (document.length === 0) return no('empty', 'No bill was uploaded.');
    if (document.length > LIMITS.maxBytes)
      return no('too-large', `${side} is over the upload limit.`);

    // The file itself decides what it is. Never the extension, never a
    // `Content-Type` the caller chose (D-20).
    const kind = sniff(document);
    if (!kind)
      return no(
        'unsupported-type',
        `${side} is not a PDF, a JPEG or a PNG. A photograph of the bill, or the PDF the ` +
          'utility emailed, both work.',
      );

    // Both sides confident and disagreeing. A vague declaration — some Android
    // cameras say `application/octet-stream` — is not a disagreement, and must
    // not be treated as one: that would block a real owner, which D-20 says is
    // worse than no control at all.
    const claimed = typeof declaredType === 'string' ? declaredKind(declaredType) : null;
    if (claimed && claimed !== kind)
      return no(
        'content-mismatch',
        `${side} is labelled ${claimed.toUpperCase()} but its contents are ${kind.toUpperCase()}. ` +
          'Re-save it and try again.',
      );

    documents.push({ document, kind });
    request.documents.push({
      data,
      declaredType: typeof declaredType === 'string' ? declaredType : '',
    });
  }

  return { ok: true, request, documents };
}

/**
 * What the handler needs besides the model: where a log line goes, and what the
 * last call cost. Both are injected for the same reason the reader is — so the
 * tested handler needs no credential and writes nowhere (E1.4).
 */
export interface HandlerDeps {
  read: ModelReader;
  log?: LogSink;
  usage?: () => ModelUsage | null;
  /** Injected so the handler has no clock of its own to reach for. */
  now?: () => number;
}

export function createHandler(deps: ModelReader | HandlerDeps) {
  const { read, log = consoleSink, usage, now = Date.now } =
    typeof deps === 'function' ? ({ read: deps } as HandlerDeps) : deps;

  return async function handler(event: HttpEvent): Promise<HttpResponse> {
    const started = now();
    const checked = gate(event);
    if (!checked.ok) {
      // A rejected request is logged too, and it is the half most worth having:
      // it is what an oversized body or a sniff failure looks like from the
      // outside. Its size is unknown by definition when the body never parsed.
      log(buildLogLine({ bytes: 0, kind: 'rejected', result: checked.result, ms: now() - started }));
      return respond(checked.result);
    }

    const { request, documents } = checked;
    // What the log is allowed to say about the upload: how big it was, what the
    // magic bytes said, and how many files there were. Never anything read off
    // them (D-19).
    const bytes = documents.reduce((n, d) => n + d.document.length, 0);
    const kind = documents[0].kind;
    // `gate` already resolved these; this is the narrowing, not a second
    // decision.
    const found = resolve(request.providerId, request.planId);
    if (!('provider' in found)) return respond({ ok: false, error: found });
    const { provider, plan } = found;

    const record = (result: ExtractResult): HttpResponse => {
      log(
        buildLogLine({
          bytes,
          kind,
          documents: documents.length,
          result,
          usage: usage?.(),
          ms: now() - started,
        }),
      );
      return respond(result);
    };

    try {
      const text = await read({
        documents,
        provider,
        plan,
        prompt: extractionPrompt(provider, plan),
        schema: billFieldsSchema(provider, plan),
      });
      return record(
        reviewed(parseCandidateJson(text, request.providerId, request.planId), provider, plan),
      );
    } catch (e) {
      // Nothing about the document goes into this message. D-19 allows size and
      // content type in the log, and nothing else.
      const message = e instanceof Error ? e.message : String(e);
      const throttled = /throttl|too many requests|rate limit/i.test(message);
      return record(
        throttled
          ? fail('rate-limited', 'The reader is busy. Wait a moment and try again.')
          : fail('internal', 'The bill could not be read. Type it in, or try again.'),
      );
    }
  };
}
