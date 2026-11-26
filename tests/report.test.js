import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex } from '../js/sha256.js';
import { evaluateLab, POLICY_IDS, ATTACK_IDS } from '../js/spend-lab.js';
import {
  canonicalJson, sealText, stripSeal, verifySealedText, SEAL_PREFIX,
  buildReport, reportJson, reportCsv, reportMarkdown, csvCell, reasonLabel,
  encodeBookmark, decodeBookmark
} from '../js/report.js';

const lab = evaluateLab('zero-drain');
const report = buildReport(lab);

// --- canonicalJson ---

test('RPT 001: canonicalJson sorts top level keys', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('RPT 002: canonicalJson sorts nested object keys', () => {
  assert.equal(canonicalJson({ z: { y: 1, x: 2 } }), '{"z":{"x":2,"y":1}}');
});

test('RPT 003: canonicalJson leaves array order alone', () => {
  assert.equal(canonicalJson([3, 1, 2]), '[3,1,2]');
});

test('RPT 004: canonicalJson handles primitives', () => {
  assert.equal(canonicalJson('hi'), '"hi"');
  assert.equal(canonicalJson(42), '42');
  assert.equal(canonicalJson(true), 'true');
  assert.equal(canonicalJson(null), 'null');
});

test('RPT 005: canonicalJson is order independent on equal objects', () => {
  const a = { m: 1, n: { p: 2, q: [1, 2] }, o: 'x' };
  const b = { o: 'x', n: { q: [1, 2], p: 2 }, m: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

test('RPT 006: canonicalJson of report is stable across calls', () => {
  assert.equal(canonicalJson(report), canonicalJson(report));
});

test('RPT 007: canonicalJson differs when any value differs', () => {
  const other = { ...report, policy: 'unrestricted' };
  assert.notEqual(canonicalJson(other), canonicalJson(report));
});

test('RPT 008: canonicalJson escapes strings like JSON.stringify', () => {
  assert.equal(canonicalJson({ s: 'a"b' }), '{"s":"a\\"b"}');
});

// --- seal and verify ---

test('RPT 009: sealText appends a sha256 trailer line', () => {
  const sealed = sealText('hello');
  assert.ok(sealed.endsWith('\n' + SEAL_PREFIX + sha256Hex('hello') + '\n'));
});

test('RPT 010: sealText on newline terminated text avoids a blank line', () => {
  const sealed = sealText('hello\n');
  assert.ok(!sealed.includes('\n\n'));
  assert.ok(sealed.endsWith('\n'));
});

test('RPT 011: verifySealedText accepts a freshly sealed document', () => {
  assert.equal(verifySealedText(sealText('document body')).ok, true);
});

test('RPT 012: verifySealedText rejects a body edit', () => {
  const sealed = sealText('document body');
  assert.equal(verifySealedText(sealed.replace('body', 'tampered')).ok, false);
});

test('RPT 013: verifySealedText rejects a swapped digest', () => {
  const sealed = sealText('abc');
  const swapped = sealed.replace(sha256Hex('abc'), sha256Hex('xyz'));
  assert.equal(verifySealedText(swapped).ok, false);
});

test('RPT 014: verifySealedText rejects a truncated document', () => {
  const sealed = sealText('line1\nline2\nline3');
  assert.equal(verifySealedText(sealed.replace('line2\n', '')).ok, false);
});

test('RPT 015: verifySealedText reports a missing digest', () => {
  const r = verifySealedText('no digest here');
  assert.equal(r.ok, false);
  assert.equal(r.digest, null);
});

test('RPT 016: verifySealedText reports a malformed digest', () => {
  const r = verifySealedText('body\n' + SEAL_PREFIX + 'nothex\n');
  assert.equal(r.ok, false);
  assert.ok(r.reason.length > 0);
});

test('RPT 017: verifySealedText exposes digest and recomputed values', () => {
  const r = verifySealedText(sealText('payload'));
  assert.equal(r.digest, sha256Hex('payload'));
  assert.equal(r.recomputed, sha256Hex('payload'));
});

test('RPT 018: stripSeal returns body and digest separately', () => {
  const { body, digest } = stripSeal(sealText('multi\nline\nbody'));
  assert.equal(body, 'multi\nline\nbody');
  assert.equal(digest, sha256Hex('multi\nline\nbody'));
});

test('RPT 019: stripSeal on unsealed text returns null digest', () => {
  assert.equal(stripSeal('plain').digest, null);
});

test('RPT 020: appended whitespace after digest still verifies', () => {
  const sealed = sealText('x');
  assert.equal(verifySealedText(sealed + '\n\n').ok, true);
});

test('RPT 021: single character change anywhere breaks verification', () => {
  const sealed = sealText('abcdefghij');
  for (const pos of [0, 4, 9]) {
    const t = sealed.slice(0, pos) + 'Z' + sealed.slice(pos + 1);
    assert.equal(verifySealedText(t).ok, false, 'edit at ' + pos);
  }
});

test('RPT 022: an inserted newline breaks verification', () => {
  const sealed = sealText('abcdef');
  assert.equal(verifySealedText(sealed.replace('cd', 'c\nd')).ok, false);
});

test('RPT 023: a duplicate digest line breaks verification', () => {
  const sealed = sealText('data');
  const doubled = sealed.trimEnd() + '\n' + SEAL_PREFIX + sha256Hex('data') + '\n';
  assert.equal(verifySealedText(doubled).ok, false);
});

// --- csvCell injection safety ---

test('RPT 024: csvCell prefixes a leading equals sign', () => {
  assert.equal(csvCell('=SUM(A1:A9)'), "'=SUM(A1:A9)");
});

test('RPT 025: csvCell prefixes a leading plus', () => {
  assert.equal(csvCell('+cmd'), "'+cmd");
});

test('RPT 026: csvCell prefixes a leading minus', () => {
  assert.equal(csvCell('-10'), "'-10");
});

test('RPT 027: csvCell prefixes a leading at sign', () => {
  assert.equal(csvCell('@now'), "'@now");
});

test('RPT 028: csvCell prefixes a leading tab', () => {
  assert.equal(csvCell('\t=1'), "'\t=1");
});

test('RPT 029: csvCell prefixes and quotes a leading carriage return', () => {
  const out = csvCell('\r=1');
  assert.ok(out.startsWith('"\'') && out.endsWith('"'), out);
});

test('RPT 030: csvCell prefixes formula after leading spaces', () => {
  assert.equal(csvCell('  =1+1'), "'  =1+1");
});

test('RPT 031: csvCell leaves ordinary text alone', () => {
  assert.equal(csvCell('Bean Pipeline'), 'Bean Pipeline');
});

test('RPT 032: csvCell leaves mid string equals alone', () => {
  assert.equal(csvCell('a=b'), 'a=b');
});

test('RPT 033: csvCell quotes a comma cell', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
});

test('RPT 034: csvCell doubles embedded quotes', () => {
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
});

test('RPT 035: csvCell quotes a newline cell', () => {
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
});

test('RPT 036: csvCell handles combined quote comma newline', () => {
  assert.equal(csvCell('a,"b\nc"'), '"a,""b\nc"""');
});

test('RPT 037: csvCell stringifies numbers', () => {
  assert.equal(csvCell(42), '42');
  assert.equal(csvCell(0), '0');
});

test('RPT 038: csvCell renders null and undefined empty', () => {
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('RPT 039: csvCell prefixes negative numbers too', () => {
  assert.equal(csvCell(-5), "'-5");
});

test('RPT 040: csvCell on negative money keeps sign readable', () => {
  const out = csvCell(-1234);
  assert.ok(out.startsWith("'"));
});

// --- buildReport shape ---

test('RPT 041: report carries the v1 schema marker', () => {
  assert.equal(report.schema, 'agentpay/spend-audit-v1');
});

test('RPT 042: report summary mirrors lab metrics', () => {
  assert.equal(report.summary.blockedAttacks, lab.blockedAttacks);
  assert.equal(report.summary.attacksTotal, lab.attacksTotal);
  assert.equal(report.summary.capitalProtectedPct, lab.capitalProtectedPct);
});

test('RPT 043: report attempt count matches combined run', () => {
  assert.equal(report.attempts.length, lab.run.results.length);
});

test('RPT 044: report attack rows mirror lab attack rows', () => {
  assert.equal(report.attacks.length, lab.attacks.length);
  for (let i = 0; i < report.attacks.length; i++) {
    assert.equal(report.attacks[i].id, lab.attacks[i].id);
    assert.equal(report.attacks[i].stopped, lab.attacks[i].stopped);
  }
});

test('RPT 045: report attempts carry seq clock kind merchant cents decision', () => {
  for (const a of report.attempts) {
    assert.ok(Number.isInteger(a.seq));
    assert.match(a.clock, /^\d\d:\d\d$/);
    assert.ok(a.kind === 'legit' || a.kind === 'attack');
    assert.ok(Number.isInteger(a.cents));
    assert.ok(a.decision === 'approved' || a.decision === 'blocked');
  }
});

test('RPT 046: report is deterministic for the same lab', () => {
  assert.deepEqual(buildReport(evaluateLab('zero-drain')), report);
});

test('RPT 047: report cents fields are all integers', () => {
  const fields = [report.summary.attemptedCents, report.summary.approvedCents, report.summary.blockedCents];
  for (const f of fields) assert.ok(Number.isInteger(f));
});

test('RPT 048: report summary conservation matches the flag', () => {
  assert.equal(report.summary.conservationExact, true);
  assert.equal(report.summary.attemptedCents, report.summary.approvedCents + report.summary.blockedCents);
});

// --- format outputs ---

test('RPT 049: reportJson parses back to an object with integrity block', () => {
  const parsed = JSON.parse(reportJson(report));
  assert.equal(parsed.schema, 'agentpay/spend-audit-v1');
  assert.equal(parsed.integrity.algorithm, 'SHA-256');
  assert.equal(parsed.integrity.keyed, false);
});

test('RPT 050: reportJson sealed then verified round trips', () => {
  assert.equal(verifySealedText(sealText(reportJson(report))).ok, true);
});

test('RPT 051: reportCsv has a header row and one row per attempt', () => {
  const csv = reportCsv(report);
  const dataRows = csv.split('\n').filter((l) => /^\d+,/.test(l));
  assert.equal(dataRows.length, report.attempts.length);
});

test('RPT 052: reportCsv sealed then verified round trips', () => {
  assert.equal(verifySealedText(sealText(reportCsv(report))).ok, true);
});

test('RPT 053: reportCsv escapes a hostile merchant label cell', () => {
  const hostile = { ...report, attempts: [{ ...report.attempts[0], merchantLabel: '=1+1', cents: 5, seq: 0, clock: '00:00', kind: 'legit', attack: null, merchantId: 'x', key: 'k', sessionId: 's', decision: 'approved', reasons: [] }] };
  const csv = reportCsv(hostile);
  assert.ok(csv.includes("'=1+1"));
});

test('RPT 054: reportMarkdown contains summary and attack tables', () => {
  const md = reportMarkdown(report);
  assert.ok(md.includes('## Summary'));
  assert.ok(md.includes('## Attacks'));
  assert.ok(md.includes('## Attempt Log'));
  assert.ok(md.includes('## Integrity'));
});

test('RPT 055: reportMarkdown sealed then verified round trips', () => {
  assert.equal(verifySealedText(sealText(reportMarkdown(report))).ok, true);
});

test('RPT 056: reportMarkdown states the digest is unkeyed', () => {
  const md = reportMarkdown(report);
  assert.ok(md.includes('unkeyed'));
  assert.ok(md.includes('not a signature'));
});

test('RPT 057: reportMarkdown has one row per attempt in the log table', () => {
  const rows = reportMarkdown(report).split('\n').filter((l) => /^\| \d+ \|/.test(l));
  assert.equal(rows.length, report.attempts.length);
});

test('RPT 058: all three exports seal to distinct digests', () => {
  const ds = new Set([
    stripSeal(sealText(reportJson(report))).digest,
    stripSeal(sealText(reportCsv(report))).digest,
    stripSeal(sealText(reportMarkdown(report))).digest
  ]);
  assert.equal(ds.size, 3);
});

test('RPT 059: tampering with one attack verdict in JSON fails verify', () => {
  const sealed = sealText(reportJson(report));
  const t = sealed.replace('"stopped": true', '"stopped": false');
  assert.equal(verifySealedText(t).ok, false);
});

test('RPT 060: tampering with a csv amount fails verify', () => {
  const sealed = sealText(reportCsv(report));
  const t = sealed.replace('400000', '400001');
  assert.equal(verifySealedText(t).ok, false);
});

test('RPT 061: tampering with markdown title fails verify', () => {
  const sealed = sealText(reportMarkdown(report));
  const t = sealed.replace('Spend Audit', 'Spend Fraud');
  assert.equal(verifySealedText(t).ok, false);
});

// --- reasonLabel ---

test('RPT 062: reasonLabel maps every engine reason', () => {
  for (const r of ['per.tx.cap', 'velocity.count', 'daily.ceiling', 'merchant.allowlist', 'idempotency.replay', 'session.revoked']) {
    assert.notEqual(reasonLabel(r), r);
  }
});

test('RPT 063: reasonLabel passes unknown reasons through', () => {
  assert.equal(reasonLabel('mystery.reason'), 'mystery.reason');
});

// --- bookmark codec ---

test('RPT 064: encodeBookmark returns an ap= payload', () => {
  assert.ok(encodeBookmark({ policy: 'zero-drain', attack: 'burst' }).startsWith('ap='));
});

test('RPT 065: decodeBookmark round trips policy and attack', () => {
  const d = decodeBookmark(encodeBookmark({ policy: 'velocity-daily', attack: 'salami' }));
  assert.deepEqual(d, { policy: 'velocity-daily', attack: 'salami' });
});

test('RPT 066: decodeBookmark accepts a leading hash character', () => {
  const d = decodeBookmark('#' + encodeBookmark({ policy: 'per-tx-cap', attack: 'all' }));
  assert.deepEqual(d, { policy: 'per-tx-cap', attack: 'all' });
});

test('RPT 067: every policy id round trips through the codec', () => {
  for (const p of POLICY_IDS) {
    const d = decodeBookmark(encodeBookmark({ policy: p, attack: 'all' }));
    assert.equal(d.policy, p);
  }
});

test('RPT 068: every attack id round trips through the codec', () => {
  for (const a of ATTACK_IDS) {
    const d = decodeBookmark(encodeBookmark({ policy: 'zero-drain', attack: a }));
    assert.equal(d.attack, a);
  }
});

test('RPT 069: unknown policy falls back to the first policy on encode', () => {
  const d = decodeBookmark(encodeBookmark({ policy: 'bogus', attack: 'all' }));
  assert.equal(d.policy, POLICY_IDS[0]);
});

test('RPT 070: unknown attack falls back to all on encode', () => {
  const d = decodeBookmark(encodeBookmark({ policy: 'zero-drain', attack: 'bogus' }));
  assert.equal(d.attack, 'all');
});

test('RPT 071: decodeBookmark rejects a foreign prefix', () => {
  assert.equal(decodeBookmark('xy=abc'), null);
});

test('RPT 072: decodeBookmark rejects bad base64', () => {
  assert.equal(decodeBookmark('ap=%%%'), null);
});

test('RPT 073: decodeBookmark rejects truncated payload', () => {
  const full = encodeBookmark({ policy: 'zero-drain', attack: 'burst' });
  assert.equal(decodeBookmark(full.slice(0, -3)), null);
});

test('RPT 074: decodeBookmark rejects a tampered payload tail', () => {
  const full = encodeBookmark({ policy: 'zero-drain', attack: 'burst' });
  const t = full.slice(0, -1) + (full.endsWith('A') ? 'B' : 'A');
  assert.equal(decodeBookmark(t), null);
});

test('RPT 075: decodeBookmark rejects non string input', () => {
  assert.equal(decodeBookmark(null), null);
  assert.equal(decodeBookmark(42), null);
  assert.equal(decodeBookmark(undefined), null);
});

test('RPT 076: decodeBookmark rejects a wrong version', () => {
  const payload = 'ap=' + btoa(JSON.stringify({ v: 2, p: 'zero-drain', a: 'all' })).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 077: decodeBookmark rejects an extra field', () => {
  const payload = 'ap=' + btoa(JSON.stringify({ v: 1, p: 'zero-drain', a: 'all', x: 1 })).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 078: decodeBookmark rejects a missing field', () => {
  const payload = 'ap=' + btoa(JSON.stringify({ v: 1, p: 'zero-drain' })).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 079: decodeBookmark rejects an unknown policy id inside valid json', () => {
  const payload = 'ap=' + btoa(JSON.stringify({ v: 1, p: 'made-up', a: 'all' })).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 080: decodeBookmark rejects an unknown attack id inside valid json', () => {
  const payload = 'ap=' + btoa(JSON.stringify({ v: 1, p: 'zero-drain', a: 'made-up' })).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 081: decodeBookmark rejects non object json', () => {
  const payload = 'ap=' + btoa(JSON.stringify([1, 2, 3])).replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 082: decodeBookmark rejects scalar json', () => {
  const payload = 'ap=' + btoa('42').replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 083: decodeBookmark rejects a json string', () => {
  const payload = 'ap=' + btoa('"zero-drain"').replace(/=+$/, '');
  assert.equal(decodeBookmark(payload), null);
});

test('RPT 084: encodeBookmark output is pure base64url', () => {
  const out = encodeBookmark({ policy: 'allowlist-idem', attack: 'replay' }).slice(3);
  assert.match(out, /^[A-Za-z0-9\-_]+$/);
});

test('RPT 085: two different selections encode differently', () => {
  assert.notEqual(
    encodeBookmark({ policy: 'unrestricted', attack: 'all' }),
    encodeBookmark({ policy: 'zero-drain', attack: 'all' })
  );
});

test('RPT 086: encodeBookmark is deterministic', () => {
  const s = { policy: 'velocity-daily', attack: 'overflow' };
  assert.equal(encodeBookmark(s), encodeBookmark(s));
});

test('RPT 087: canonicalJson follows JSON omission and array null semantics', () => {
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson([undefined, 2]), '[null,2]');
});

test('RPT 088: canonicalJson rejects circular input with a type error', () => {
  const circular = { a: 1 };
  circular.self = circular;
  assert.throws(() => canonicalJson(circular), TypeError);
});
