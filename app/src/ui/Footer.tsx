/**
 * The site footer: what the product is, what happens to your data, where the
 * rates come from, and who made it.
 *
 * Every claim here has to stay true as the app changes — the data column
 * restates D-19 and the rates column restates the provider-profile rule in
 * CLAUDE.md. Change either decision and this copy changes with it.
 *
 * No contact address yet: the owner has not set up the mailbox (P-07). Add it
 * here and on privacy.html together when that is closed.
 */
export function Footer() {
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer print-hide">
      <div className="page">
        <div className="footer-inner">
          <div>
            <p className="footer-name">Fairmeter</p>
            <p className="hint">
              One official meter, several households, one bill — divided in proportion to the
              units each used, down to the paisa.
            </p>
          </div>
          <div>
            <p className="footer-heading">Your data</p>
            <p className="hint">
              No account. Cycles and bill scans are saved in this browser only — use Export in
              History for a backup you keep. A bill you choose to read is sent to be read, then
              discarded; it is never stored on the server.
            </p>
          </div>
          <div>
            <p className="footer-heading">Rates</p>
            <p className="hint">
              Transcribed from each state regulator’s tariff order; a provider marked indicative
              says so. Fairmeter is not affiliated with Torrent Power or any other utility —
              check every share against your bill.
            </p>
          </div>
        </div>

        <div className="footer-base">
          <p>
            © {year} Rohan Upadhyay · A{' '}
            <a href="https://halclyon.app">Halclyon</a> project
          </p>
          <nav aria-label="Legal">
            <a href="/privacy.html">Privacy</a>
            <a href="/terms.html">Terms</a>
          </nav>
          <p className="footer-build">
            v{__APP_VERSION__} · updated {__BUILD_MONTH__}
          </p>
        </div>
      </div>
    </footer>
  );
}
