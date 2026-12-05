import type { DocumentKind } from './types';

/**
 * The rescue path for an oversized photograph (D-27, E3.1).
 *
 * D-22's promise was that the owner never resizes anything by hand, and a
 * high-megapixel phone can break that promise on its own. So a photograph over
 * the per-file cap is re-encoded here rather than refused — the only case in
 * which this runs at all. Under the cap, the file the owner picked is the file
 * that is sent, untouched: a re-encode costs exactly the detail the model needs
 * to read small printed rates, and it is never worth paying when it buys
 * nothing.
 *
 * It deliberately does NOT stitch the two sides into one image. Each file is
 * sniffed on its own, and a synthetic composite is a file whose magic bytes say
 * nothing about what was photographed — which would spend one of D-20's
 * controls to save a request that is already allowed to carry two documents.
 *
 * Browser-only, and loaded on demand, so nothing here is in the bundle's
 * critical path and nothing here runs in a test environment with no canvas.
 */

/** Longest edge, in pixels, at each attempt. A bill is text: width is legibility. */
const WIDTHS = [2400, 1800, 1400];

/** JPEG quality at each attempt, paired with the widths above. */
const QUALITY = [0.85, 0.8, 0.75];

const blobOf = (bytes: Uint8Array, kind: DocumentKind): Blob =>
  new Blob([bytes as BlobPart], { type: kind === 'png' ? 'image/png' : 'image/jpeg' });

/**
 * Decoded through `createImageBitmap`, which decodes off the main thread and,
 * unlike an `<img>`, does not need the element to be in a document.
 */
async function decode(bytes: Uint8Array, kind: DocumentKind): Promise<ImageBitmap> {
  return createImageBitmap(blobOf(bytes, kind));
}

function render(image: ImageBitmap, longestEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, longestEdge / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d context');
  // White rather than transparent: a PNG photographed with an alpha channel
  // becomes black text on black when it is flattened into a JPEG.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const encode = (canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

/**
 * Smallest version of this image that is still worth reading, or the original
 * if nothing helped.
 *
 * Always JPEG out: a photograph re-encoded as PNG is usually LARGER than the
 * JPEG it came from, which would defeat the only reason this function exists.
 * It stops at the first attempt that fits, so a file a little over the cap
 * keeps almost all of its detail.
 *
 * Never throws. A browser without `createImageBitmap`, a canvas the browser
 * refuses to read back, an image it cannot decode — all of them return the
 * original bytes, and `checkFile` then refuses the file with the plain
 * over-the-limit message. A failure to shrink must never look like a success.
 */
export const shrinkImage = async (
  bytes: Uint8Array,
  kind: DocumentKind,
  limit: number,
): Promise<Uint8Array> => {
  if (kind === 'pdf') return bytes;
  let image: ImageBitmap;
  try {
    image = await decode(bytes, kind);
  } catch {
    return bytes;
  }

  try {
    for (let i = 0; i < WIDTHS.length; i++) {
      const blob = await encode(render(image, WIDTHS[i]), QUALITY[i]);
      if (!blob) continue;
      if (blob.size <= limit) return new Uint8Array(await blob.arrayBuffer());
    }
    return bytes;
  } catch {
    return bytes;
  } finally {
    image.close();
  }
};
