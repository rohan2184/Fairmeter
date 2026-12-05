# CLAUDE.md

Guidance for Claude Code when working in this repository.

Fairmeter is one sub-project of the **halclyon** umbrella folder (`../CLAUDE.md`). It is its
own git repository: every path below is relative to this folder, and git commands run here.

## Project

**Electricity Bill Split** — a web app that splits one official electricity bill (single
utility meter) between the **households** sharing the connection, using readings from
private sub-meters.

Never say "tenants" in the model: a property may be occupied entirely by tenants with an
absent owner. The unit of the model is a household, which is either metered or unmetered
(D-08).

## Repository layout

| Path | Purpose |
|------|---------|
| `docs/PROBLEM_STATEMENT.md` | Problem definition, reference-bill anatomy, scope, correctness properties |
| `docs/SPEC.md` | Domain model, calculation contract, architecture, validation rules |
| `docs/DECISIONS.md` | Decisions log — ✅ decided / ⏳ pending. **Read before implementing anything.** |
| `docs/ROADMAP.md` | Versions → phases → sub-phases, each with a checkpoint. **Says what to build next; update its status column as you go.** |
| `docs/PROVIDERS.md` | Utility research: who bills where, every tariff figure and its source |
| `docs/BRAND.md` | Type, colour, tokens, voice. `app/src/styles.css` wins if they disagree |
| `reference/100113210.pdf` | Reference bill: Torrent Power, Ahmedabad, July 2026, Non-RGP Commercial |
| `reference/Monthly Meter Reading Form (Responses).xlsx` | The owner's original spreadsheet — what this app replaces |
| `tools/seed_history.py` | Regenerates the seed below from the spreadsheet |
| `seed/spreadsheet-history.json` | The spreadsheet's 7 cycles, restated (D-12). Import via History → Import |
| `app/src/engine/` | Pure calculation engine — no storage, no DOM, no clock |
| `app/src/engine/align.ts` | Sub-meter window → bill window interpolation (D-13) |
| `app/src/engine/providers/` | Provider catalogue + profile→bill builder (D-10) |
| `app/src/storage/` | `CycleStore` interface + localStorage implementation, and `scans.ts` — the IndexedDB scan store, keyed by cycle id and kept out of `CycleStore` entirely (D-19, D-28) |
| `app/src/extract/` | Browser half of extraction: wire contract (`types.ts`), response parser, generated schema, the shared magic-byte sniffer, the `/api/extract` client, and the canvas downscale rescue (D-27) |
| `app/src/ui/`, `app/src/export/` | React components; WhatsApp text + print output |
| `app/src/ui/Upload.tsx` | Upload control — both sides of the bill, explicit states, no spinner without a way out (E3.1) |
| `app/src/ui/CrossCheck.tsx` | Computed payable against the printed one, stated in rupees (D-18, E3.3) |
| `app/src/ui/readMarks.ts` | Which values were read off the bill rather than typed. Never reaches the engine, the store or an export (E3.2) |
| `app/src/ui/scanView.ts` | Opens a stored scan in a new tab. Object URLs are a view concern, so they live here rather than in `storage/` (E4.2) |
| `app/public/404.html`, `50x.html` | Standalone branded status pages — no bundle, no webfont (D-16) |
| `lambda/extract/` | Bill-extraction handler (D-17): request gate, magic-byte sniff, prompt, failure taxonomy, log discipline (D-19). Tested by `app`'s vitest run; the model call is injected, so the tests cost nothing |
| `lambda/extract/bedrock.ts` | The one Messages call, and the only file here that reaches the network. Its own `package.json` keeps the model SDK out of the browser bundle |
| `lambda/extract/live.test.ts` | The only test that costs money. Skipped unless `FAIRMETER_LIVE=1`; run with `AWS_PROFILE=fairmeter-admin` (D-23) |
| `infra/` | AWS CDK stack: private S3 + CloudFront static hosting (D-15). `npm run deploy` |
| `discard/` | Retired material kept out of the way — see `discard/README.md` (D-16) |

## Commands

```bash
cd app
npm run dev     # http://localhost:5173
npm test        # vitest run — engine + reference-bill golden test
npm run build   # tsc -b && vite build
```

`tsconfig` has `erasableSyntaxOnly` on: no constructor parameter properties, no enums.

## Domain rules currently in force

Every bill component is apportioned by a **single consumption ratio**
(`units_i / total_official_units`) — including fixed charges (D-01), previous dues,
delayed payment charges and rounding (D-02). Shares must sum **exactly** to the bill total.

Three kinds of meter, and they are not interchangeable (D-08, D-09):

- **household sub-meter** — a party that owes money;
- **common meter** — measured shared load (pump, lift, porch light). Not a household; its
  units are shared across households by `commonPolicy`;
- **the residual** — `official − every meter above`. Unknown by construction. Lands on the
  single unmetered household, or splits by `residualPolicy` if all are metered.

Sub-meters are read on a different day from the official meter, and the gap moves (D-13).
Given reading dates, `engine/align.ts` interpolates each meter's cumulative curve to the
bill's window; without dates it returns the raw delta and nothing changes. Never "fix" this
by scaling units by `billDays / meterDays` — that discards the extra days permanently.
Each cycle keeps the reading *before* last (`prior`), rolled forward automatically, which
is what makes the alignment exact rather than an extrapolation.

Reference bill charge stack (see `docs/PROBLEM_STATEMENT.md` §3 for values):
energy (per-unit) → fixed (per kW per month) → base FPPAS (per-unit) →
FPPAS % of the three above → govt duty % of that subtotal → account-level dues/DPC/rounding.

Money is **integer paise everywhere**. Allocation uses the largest-remainder method
(`engine/money.ts`), which guarantees each component's parts sum back to it exactly.
Any change there must keep `engine.test.ts`'s conservation cases green.

Slab tariffs shipped (D-11): slabs are evaluated once over the whole official reading and
then split pro-rata, so everyone pays the same blended rate. **Slab widths are per month** —
multiply by `billingMonths`.

Adding a utility means adding an entry to `engine/providers/registry.ts` and a section to
`docs/PROVIDERS.md`. Never invent rates: mark a profile `indicative` when the figures came from
anything other than the regulator's tariff order, and the UI will say so.

## Stack

React + TypeScript + Vite, Vitest for tests (D-06). The form is generated from the selected
provider profile; engine internals are a generic ordered component list (`perUnit |
slabPerUnit | flat | perKwPerMonth | perInstallationPerMonth | percentOfSubtotal`), which is
what lets a new utility be data rather than code (D-05, D-10).

Outputs (D-07): on-screen breakdown table, WhatsApp-ready copy-paste text, printable
statement (`@media print` in `styles.css`), and a history view over saved cycles.

## Working conventions

- Persistence is **browser-local in v1, backend later** (D-03). Keep the calculation
  engine free of any storage dependency; storage must be swappable and data
  JSON-exportable.
- The calculation engine is the core asset — it should be pure, deterministic, and unit
  tested against the reference bill's exact figures.
- Never silently drop rounding remainders; surface them.
- **A bill has two sides and the rates are on the back** (D-27). `ExtractRequest` carries one
  or two documents, front first, in a single Messages call; the gate sniffs and sizes each one
  separately (8 MB per file, 16 MB per request). Never stitch the two into one image — the
  per-file sniff is one of D-20's controls. An oversized photograph is downscaled in the
  browser rather than refused, and a failed downscale refuses the file rather than sending it.
- **The scan is a receipt; the figures are the record** (D-19, D-28). The upload is kept in
  IndexedDB keyed by cycle id — both sides, in the form that was actually SENT, so the
  evidence is what the model was shown. A scan that cannot be written never blocks the cycle
  being saved; it is reported in a sentence. Deleting a cycle deletes its scan, and a scan can
  be removed on its own. `exportAll()` stays text-only JSON: a cycle travels, its scan does not.
- **Bill extraction never computes money** (D-18). A model reads the paper bill and proposes
  the strings the owner would have typed — a candidate `BillFields`. The engine recomputes
  from those exactly as from typed ones, `printedPayable` cross-checks the result, and
  nothing is saved until a person confirms. Nothing under `engine/` may import the
  extraction module, reach the network, or read a clock. Extraction lives in `app/src/extract/`.
- When a policy question comes up, check `docs/DECISIONS.md` first. If it is unanswered, ask
  the user rather than assuming — then record the answer there.

## Reading the reference PDF

**It has two pages, and they carry different halves of the answer.** Page 1 is the meter
readings, sanctioned load, reading date, billing month and amount payable. Page 2 — "BILL
DETAILS" — is the itemised charge stack *and* the TARIFF STRUCTURE table, which is where
almost every per-unit rate and fixed charge is actually printed, in rows covering every
tariff Torrent sells. Anything reading a bill has to read both sides, and has to pick the
table row matching the tariff and the load band; a residential rate on a commercial bill is
the misread with no symptom.

`pdftoppm` is not installed, so `Read` cannot render the PDF. Extract text with:

```powershell
python -c "from pypdf import PdfReader; print('\n'.join(p.extract_text() for p in PdfReader(r'reference\100113210.pdf').pages))"
```

(Run from this folder. `pypdf` is already installed for the system Python at `C:\Python314\python.exe`.)
