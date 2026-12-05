import type { ScanPage } from '../storage/scans';

/**
 * Showing a stored scan (E4.2).
 *
 * The bytes are opened in a new tab rather than drawn into the page, and the
 * reason is the format: a scan is a PDF as often as it is a photograph, and the
 * browser already has a viewer for both that can zoom, rotate and print. A
 * thumbnail gallery would be a worse version of a thing every device ships.
 *
 * Kept out of `storage/` on purpose — object URLs and windows are view
 * concerns, and the store should stay a store.
 */

const MIME: Record<ScanPage['kind'], string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

/**
 * Opens each page, front first. Returns false when the browser would not do it
 * — a blocked pop-up is the common case, and the caller says so rather than
 * leaving a button that appears to do nothing.
 */
export function openScan(pages: ScanPage[]): boolean {
  if (pages.length === 0) return false;
  try {
    for (const page of pages) {
      const url = URL.createObjectURL(
        new Blob([page.bytes as unknown as BlobPart], { type: MIME[page.kind] }),
      );
      const win = window.open(url, '_blank', 'noopener');
      if (!win) {
        URL.revokeObjectURL(url);
        return false;
      }
      // Revoked on a timer rather than immediately: the tab needs the URL to
      // still resolve while it loads, and there is no load event to hang off
      // across a document boundary.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return true;
  } catch {
    return false;
  }
}
