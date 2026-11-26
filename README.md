# AgentPay

A policy and audit console for AI shopping agents that spend through PayPal. An owner configures
spend policies, a simulated agent proposes purchases, a deterministic risk engine scores every
proposal against those policies, and every decision lands in an approval queue and an immutable,
hash chained audit trail with before and after states.

The checkout step is simulated end to end. Nothing in this repo moves real money, calls PayPal, or
claims to.

## What It Is

AgentPay is built for a specific question: when an autonomous agent is allowed to spend, who
checks its work? The console answers it with four connected surfaces.

1. **Policy Studio.** The owner writes policies with per merchant limits, category rules, amount
   ceilings, velocity caps (transaction count and spend per sliding window), time windows in UTC
   hours, and minimum trust tiers. Policies can be added, toggled, and removed, and every change
   is appended to the audit trail.
2. **Simulated Agent.** Atlas is a scripted generator, not a live model. Runs are seeded, so the
   same run always proposes the same purchases from a synthetic catalog of ten merchants.
3. **Deterministic Risk Engine.** Every proposal is scored against every enabled, matching policy.
   Rule hits, velocity checks, and trust tiers produce a 0 to 100 score and a decision. Same
   inputs, same outputs, on every machine, with no clock reads inside the engine.
4. **Approval Queue, Ledger, And Audit Trail.** Proposals wait for a human decision. Approving
   runs the simulated checkout stub and writes a ledger row. The ledger is the centerpiece: an
   AG Grid Community table with sorting and filtering, plus a built in vanilla JS table that groups
   rows with counts and subtotals (one click away, and automatic if the grid cannot load). The audit trail is append only, hash chained, and
   reverified on every render, with expandable before and after states.

## Features That Work Today

- Policy Studio: add, enable and disable, and remove policies at run time.
- Seeded agent runs of 3, 5, or 8 proposals, each scored before entering the queue.
- Rule hits for amount ceilings, transaction count velocity, window spend velocity, UTC time
  windows, and trust tier minimums, plus a `no.match` default that sends unmatched spending to
  review instead of silently allowing it.
- A deterministic 0 to 100 risk score with visible signals (base, tier adjust, amount penalty,
  velocity penalty, hit penalty).
- An approval queue with approve and reject actions and a clearly labeled simulated checkout step.
- An AG Grid Community v32 ledger (vendored locally) with sortable columns, text and
  number filters, pagination, and keyboard navigation. Row grouping is an AG Grid Enterprise
  feature, so grouping lives in the built in table instead.
- A built in table, one click away through the Grouped Table toggle and used automatically when
  the AG Grid assets cannot load, that keeps
  sorting, text and status filters, and grouped sections with row counts and amount subtotals.
- An append only audit trail with FNV 1a hash chaining, chain verification, and before and after
  state diffs per entry.
- An Adversarial Spend Lab running six concrete payment abuse attacks (salami slicing, rogue
  merchant swap, idempotency replay, burst spike, unit mismatch overflow and post revocation
  session spend) against five selectable spending policies, all in integer cents with exact
  conservation, a 24 hour cumulative spend timeline, and a five policy comparator.
- SHA-256 checksummed audit exports in JSON, CSV and Markdown: a pure JS FIPS 180-4 digest
  seals each file for tamper detection (honestly unkeyed, not a signature), the CSV writer
  neutralizes spreadsheet formula metacharacters, and a strict `#ap=` URL hash codec
  bookmarks the lab state.
- An in page self test battery proving integer cent conservation, replay rejection, ceiling
  invariants, tightening monotonicity, CSV escaping, tamper detection and the SHA-256 known
  answer vectors live in the browser.
- A Verification Telemetry section computing deterministic checks in the browser: an 800 case
  policy invariant sweep, sliding window boundary proofs, an audit chain tamper test, seeded agent
  determinism and an exhaustive decision matrix, with a JSON export.
- 477 passing tests across 13 test files, all offline.

## How The Risk Engine Decides

Each enabled policy whose merchant and category match the proposal can raise rule hits. A hit
carries the severity of its policy action: `block` policies hit hard, `review` policies hit
medium, and `allow` policies record informational hits.

| Rule | Fires when |
| --- | --- |
| `ceiling` | The amount exceeds the policy max amount. |
| `velocity.count` | Prior transactions for the merchant inside the window reach the per window cap. |
| `velocity.spend` | Prior window spend plus this amount exceeds the per window spend cap. |
| `hours` | The proposal hour (UTC) falls outside the allowed start and end pair. |
| `tier` | The proposal trust tier ranks below the policy minimum. |
| `no.match` | No enabled policy matched at all, which sends the proposal to review. |

Decision precedence: any `block` severity hit means blocked, otherwise any `review` severity hit
means review, otherwise the composite score decides, and a score below 45 drops a clean proposal
to review. The score starts at 62, adjusts by trust tier (guest minus 14, premium plus 14),
subtracts penalties for amount size (capped at 20), velocity (capped at 24), and rule hits
(capped at 40), and clamps to 0 through 100. A policy verdict always beats the score: a block hit
blocks even at a high score.

## Sandbox Wiring

This is exactly where a real PayPal sandbox client id plugs in when one is available. Until then
every label in the UI says simulated, because it is.

1. **Constant.** `js/checkout.js` defines `SANDBOX_CLIENT_ID`. It reads
   `window.PAYPAL_SANDBOX_CLIENT_ID` first, so you can also set that global before `js/app.js`
   runs. Paste your sandbox client id into either place.
2. **SDK Tag.** `index.html` has a commented script tag marked
   `PAYPAL SANDBOX WIRING` in the head. Uncomment it and replace `YOUR_SANDBOX_CLIENT_ID` with the
   same sandbox client id.
3. **Call Site.** Replace the body of `createCheckout(proposal, ts)` in `js/checkout.js` with real
   Orders API calls against the sandbox environment. It currently returns a simulated receipt
   object (`orderId`, `status`, `provider`, `amount`, `live: false`, `wired`) and makes no network
   request of any kind.
4. **Relabel.** When the sandbox is actually wired, update the UI labels from "Simulated" to
   "Sandbox" so the page stays honest about what is real. `isWired()` in `js/checkout.js` already
   reports whether a client id is present, and the receipt line in the approval queue uses it.

## Running Locally

The app is a static single page app with zero build step and zero runtime network dependencies. Serve
it over HTTP so the ES modules and the local AG Grid assets load:

```
python3 -m http.server 8080
# then open http://localhost:8080
```

If the AG Grid script fails to load, the built in fallback table renders
the ledger automatically. Everything else works offline.

Run the tests with Node 18 or newer (no install step, no network):

```
npm test
```

Which runs `node --test tests/`. 474 passing tests across 13 suites: engine, risk, velocity,
ledger, agent, checkout and dom-smoke, plus `tests/analytics.test.js` (26 tests over the verification
layer), `tests/compliance.test.js` (10 tests locking the no-dash, no-model-attribution,
no-private-detail and doc consistency rules), `tests/sha256.test.js` (43 tests of FIPS 180-4
vectors, padding boundaries and a differential sweep against Node crypto),
`tests/spend-lab.test.js` (161 tests over the attack matrix, gate mechanics, workload,
metrics, timeline, malformed intake and tightening monotonicity), `tests/report.test.js` (88 tests over
canonical JSON, sealing, tamper detection, CSV escaping and the bookmark codec) and
`tests/selftest.test.js` (21 tests driving the same battery the page exposes).

## Verification Telemetry

`js/analytics.js` is a pure ES module over the engine, ledger and agent. It computes:

- **Policy invariant sweep**: 800 combinations of merchant, category, trust tier, amount and
  velocity count, checking determinism, score bounds and decision precedence.
- **Velocity boundary proof**: seven cases proving the sliding window cutoff is exclusive, the
  proposal timestamp is inclusive, and future, foreign and malformed entries are ignored.
- **Ledger tamper proof**: build a real hash chained audit trail, then mutate nine separate
  fields, including an injected extra field, and confirm `verifyChain` rejects every mutation.
  It also proves `append` is pure.
- **Agent determinism**: three seeded run sizes, identical on repeat, different across seeds,
  with strictly increasing timestamps and a shaped proposal for every entry.
- **Decision matrix**: sixteen tier and amount rows proving a policy verdict always wins over the
  score and unmatched spend routes to review.

`verificationBundle()` ties these into one reproducible JSON object with nine self checks.
The Verification Telemetry section renders the bundle in the browser with a pass or fail chip per
check, a readout, a decision matrix table, and copy and download controls. Nothing is computed
off the page and no network request is made.

## Project Structure

```
agentpay/
  index.html              Single page app entry, semantic sections, local AG Grid asset tags
  styles.css              Design system: one dark palette, vendored font stack, responsive
  package.json            Module type and test script only, zero dependencies
  LICENSE                 MIT
  README.md
  NOTES.md                Build notes from the overnight session
  js/
    engine.js             Policy normalization, evaluation, velocity checks, risk score
    ledger.js             Append only hash chained audit ledger with diffing
    agent.js              Seeded simulated shopping agent and synthetic catalog
    checkout.js           Simulated checkout stub and the sandbox wiring point
    data.js               Synthetic seed policies, ledger rows and audit entries
    format.js             Shared formatting and escaped HTML helpers
    table-fallback.js     Built in ledger table for when the grid cannot load
    analytics.js          Policy, velocity, ledger, agent and decision verification layer
    spend-lab.js          Integer cent attack lab: 6 attacks against 5 spending policies
    report.js             Checksummed audit export (JSON, CSV, Markdown) and #ap= bookmarks
    sha256.js             Pure JS FIPS 180-4 SHA-256 for tamper detection digests
    selftest.js           In page self test battery shared with the Node suite
    app.js                State, rendering, event wiring, AG Grid bootstrap, telemetry
  tests/
    engine.test.js        Policy normalization and evaluation
    risk.test.js          Score determinism, thresholds, clamps, decision mapping
    velocity.test.js      Sliding window count and spend checks
    ledger.test.js        Immutable append, hash chain, verification, diffing
    agent.test.js         Seeded generation, shape, and limits
    checkout.test.js      Simulated checkout receipt validation and determinism
    analytics.test.js     Verification layer (26 tests)
    compliance.test.js    Repository compliance rules (10 tests)
    dom-smoke.test.js     Markup, wiring and hygiene checks
    sha256.test.js        FIPS vectors, padding boundaries, Node crypto differential (43 tests)
    spend-lab.test.js     Attack matrix, gate mechanics, metrics, timeline (161 tests)
    report.test.js        Sealing, tamper detection, CSV escaping, bookmarks (88 tests)
    selftest.test.js      The page self test battery run under Node (21 tests)
```

## Design And Accessibility

- One cohesive dark navy palette with a single blue accent and semantic status colors.
- Vendored Archivo and IBM Plex Mono fonts with local system fallbacks, generous whitespace,
  Title Case headings, no emoji icons, no all caps labels, and no em dashes or en dashes anywhere in the copy.
- Semantic landmarks (`header`, `nav`, `main`, `section`, `footer`), labelled sections, aria live
  regions for queue and receipt updates, aria labels on every icon free control, a skip link, and
  visible focus rings.
- Every interactive control is a native button, input, select or checkbox, so the whole page is
  keyboard operable. AG Grid adds its own keyboard cell navigation when present.
- Fully responsive from desktop down to phones, and `prefers reduced motion` disables transitions.

## Data And Honesty

- All data in this app is synthetic and generated at load from fixed seeds. The page footer says
  so, and so does this README.
- There is no live PayPal integration, no pending integration claim, no pilot, no customer, no
  testimonial, and no metric in this repo that was not produced by the test suite or the app
  itself.
- The audit hash is FNV 1a 32 bit. It makes tampering visible in a demo; it is not cryptographic,
  and the code comments say exactly that.

## License And Author

MIT. See `LICENSE`. Written by Aariv Patel.
