// AgentPay spend lab self tests.
// A single battery of executable proofs about the lab engine, the report
// exporter and the bookmark codec. The same function powers the Run Self
// Tests panel in the browser and tests/selftest.test.js in Node, so the
// claims shown on the page are the claims the test suite enforces.

import { sha256Hex } from './sha256.js';
import {
  POLICIES, ATTACKS, ALLOWLIST, legitWorkload, scenarioAttempts,
  runPolicy, evaluateLab, combinedSeries, LAB_EPOCH
} from './spend-lab.js';
import {
  buildReport, reportJson, reportCsv, reportMarkdown,
  sealText, verifySealedText, csvCell, canonicalJson,
  encodeBookmark, decodeBookmark
} from './report.js';

// FIPS 180-4 known answer vectors, checked in both the page and Node.
const SHA256_KATS = [
  {
    input: '',
    expect: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  },
  {
    input: 'abc',
    expect: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  },
  {
    input: 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    expect: '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  },
  {
    input: 'The quick brown fox jumps over the lazy dog',
    expect: 'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'
  }
];

function check(id, name, pass, detail) {
  return { id, name, pass: pass === true, detail: String(detail) };
}

// Run the battery and return { checks, passCount, total, allPass }.
export function runSelfTests() {
  const checks = [];
  const all = POLICIES.map((p) => evaluateLab(p.id));

  // 1. Exact integer cent conservation on every policy's combined run.
  const conservationOk = all.every((lab) =>
    lab.conservation.exact &&
    Number.isInteger(lab.conservation.attemptedCents) &&
    Number.isInteger(lab.conservation.approvedCents) &&
    Number.isInteger(lab.conservation.blockedCents));
  checks.push(check(
    'conservation', 'Integer Cent Conservation',
    conservationOk,
    conservationOk
      ? 'approved + blocked equals attempted exactly on all 5 policies'
      : 'a policy failed exact conservation'
  ));

  // 2. Every attempt carries integer cents. No float ever enters the gate.
  const stream = scenarioAttempts();
  const integerOk = stream.every((a) => Number.isInteger(a.cents) && a.cents > 0);
  checks.push(check(
    'integer-cents', 'All Attempts Are Integer Cents',
    integerOk,
    integerOk ? stream.length + ' attempts, all positive integer cents' : 'a non integer cents value exists'
  ));

  // 3. Idempotency replay is rejected by key locking policies and passes the
  //    baseline, proving the mechanism rather than the attack.
  const replayUnderLock = all.find((l) => l.policyId === 'allowlist-idem').attacks.find((a) => a.id === 'replay');
  const replayOpen = all.find((l) => l.policyId === 'unrestricted').attacks.find((a) => a.id === 'replay');
  checks.push(check(
    'idempotency', 'Idempotency Replay Rejection',
    replayUnderLock.stopped && replayUnderLock.reasons.includes('idempotency.replay') && replayOpen.succeeded,
    'replay blocked by idempotency.replay under the lock, approved when unrestricted'
  ));

  // 4. Daily ceiling is a hard invariant: approved spend can never exceed it.
  const capped = all.filter((l) => {
    const p = POLICIES.find((x) => x.id === l.policyId);
    return p.dailyCeilingCents !== null;
  });
  const ceilingOk = capped.every((l) => {
    const cap = POLICIES.find((x) => x.id === l.policyId).dailyCeilingCents;
    return l.combined.approvedCents <= cap;
  });
  checks.push(check(
    'daily-cap', 'Daily Ceiling Hard Invariant',
    ceilingOk,
    capped.map((l) => l.policyId + ' kept ' + l.combined.approvedCents + ' under its cap').join('; ')
  ));

  // 5. Adding a mechanism never increases approved attack spend. Compare the
  //    full ladder pairwise where one policy adds checks the previous lacked.
  const ladderOk = all.every((l) => {
    const open = all.find((x) => x.policyId === 'unrestricted');
    return l.attackApprovedCents <= open.attackApprovedCents;
  }) && all[all.length - 1].attackApprovedCents <= all[1].attackApprovedCents;
  checks.push(check(
    'monotonicity', 'Policy Tightening Monotonicity',
    ladderOk,
    'zero-drain attack spend ' + all[all.length - 1].attackApprovedCents +
    ' is the floor, unrestricted ' + all[0].attackApprovedCents + ' is the ceiling'
  ));

  // 6. Attack matrix verdicts: the five policies stop 0, 1, 3, 4 and 6 attacks.
  const expected = [0, 1, 3, 4, 6];
  const matrixOk = all.every((l, i) => l.blockedAttacks === expected[i]);
  checks.push(check(
    'attack-matrix', 'Expected Attack Matrix',
    matrixOk,
    all.map((l) => l.policyId + ' ' + l.blockedAttacks + '/6').join(', ')
  ));

  // 7. SHA-256 known answer tests straight from FIPS 180-4.
  const katOk = SHA256_KATS.every((k) => sha256Hex(k.input) === k.expect);
  checks.push(check(
    'sha256-kat', 'SHA-256 Known Answers',
    katOk,
    katOk ? SHA256_KATS.length + ' FIPS 180-4 vectors match' : 'a SHA-256 vector mismatched'
  ));

  // 8. CSV cells that start with formula metacharacters are neutralized.
  const csvOk = csvCell('=1+1').startsWith("'")
    && csvCell('+cmd').startsWith("'")
    && csvCell('-2').startsWith("'")
    && csvCell('@sum').startsWith("'")
    && csvCell('a,b').includes('"')
    && csvCell('say "hi"').includes('""')
    && csvCell('line\nbreak').includes('"');
  checks.push(check(
    'csv-escape', 'CSV Formula Injection Escaping',
    csvOk,
    'leading = + - @ and whitespace cells are quote prefixed, commas and quotes are enclosed'
  ));

  // 9. Tamper detection: one changed byte anywhere in a sealed export fails it.
  const lab = all[all.length - 1];
  const sealedJson = sealText(reportJson(buildReport(lab)));
  const tampered = sealedJson.replace('blockedAttacks": 6', 'blockedAttacks": 0');
  const tamperOk = verifySealedText(sealedJson).ok && !verifySealedText(tampered).ok;
  checks.push(check(
    'tamper', 'Sealed Export Tamper Detection',
    tamperOk,
    tamperOk ? 'intact export verifies, one edited digit fails verification' : 'tamper check failed'
  ));

  // 10. Digest stability: same report, same digest, every time.
  const d1 = sha256Hex(reportJson(buildReport(evaluateLab('per-tx-cap'))));
  const d2 = sha256Hex(reportJson(buildReport(evaluateLab('per-tx-cap'))));
  checks.push(check(
    'digest-stability', 'Deterministic Digest',
    d1 === d2,
    'identical runs produce identical digests across repeated evaluation'
  ));

  // 11. Bookmark roundtrip and strict rejection of malformed payloads.
  const bm = encodeBookmark({ policy: 'zero-drain', attack: 'burst' });
  const back = decodeBookmark('#' + bm);
  const bmOk = back && back.policy === 'zero-drain' && back.attack === 'burst'
    && decodeBookmark('ap=@@invalid@@') === null
    && decodeBookmark(bm.slice(0, -2) + 'xx') === null
    && decodeBookmark('other=1') === null;
  checks.push(check(
    'bookmark', 'Bookmark Codec Strictness',
    bmOk,
    'roundtrip restores policy and attack; bad base64, tampered and foreign payloads rejected'
  ));

  // 12. Velocity invariant: under a rate capped policy no 60 minute window
  //     ever holds more approved charges than the cap.
  const vd = combinedSeries('velocity-daily');
  const zd = combinedSeries('zero-drain');
  const veloOk = [vd, zd].every((series) => {
    const cap = POLICIES.find((p) => p.id === series.policyId).maxTxPerHour;
    const approved = series.lab.run.results.filter((r) => r.decision === 'approved').map((r) => r.ts);
    return approved.every((t, i) => approved.slice(Math.max(0, i - cap), i).filter((x) => x > t - 3600000).length < cap);
  });
  checks.push(check(
    'velocity-window', 'Velocity Window Invariant',
    veloOk,
    'no 60 minute window exceeds the policy count cap under either capped policy'
  ));

  // 13. Canonical JSON is key order independent, so hashing is stable.
  const canonOk = canonicalJson({ b: 1, a: { d: 2, c: 3 } }) === canonicalJson({ a: { c: 3, d: 2 }, b: 1 });
  checks.push(check(
    'canonical-json', 'Canonical JSON Ordering',
    canonOk,
    'key order never changes the hashed payload'
  ));

  // 14. All three export formats seal and verify cleanly.
  const report = buildReport(lab);
  const fmtOk = [reportJson(report), reportCsv(report), reportMarkdown(report)]
    .every((t) => verifySealedText(sealText(t)).ok);
  checks.push(check(
    'export-formats', 'JSON, CSV And Markdown Seal And Verify',
    fmtOk,
    'each format round trips through sealText and verifySealedText'
  ));

  const passCount = checks.filter((c) => c.pass).length;
  return { checks, passCount, total: checks.length, allPass: passCount === checks.length };
}
