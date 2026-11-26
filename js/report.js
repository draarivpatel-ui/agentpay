// AgentPay spend audit report export and lab bookmark codec.
// Three export formats (JSON, CSV, Markdown), each sealed with an unkeyed
// SHA-256 trailer line. The digest is tamper detection, not a signature: it
// proves a saved report was not edited after export, it does not prove who
// produced it. The CSV writer prefixes spreadsheet formula metacharacters so
// a hostile or careless cell cannot execute when opened in a spreadsheet.
// The bookmark codec encodes the lab selection into a strict #ap= URL hash:
// version checked, field allowlisted, unknown or malformed input rejected.

import { sha256Hex } from './sha256.js';
import { POLICY_IDS, ATTACK_IDS, ATTACKS, centsUsd, minuteClock, DAY_MINUTES } from './spend-lab.js';

// ---------------------------------------------------------------
// Canonical serialization for hashing
// ---------------------------------------------------------------

// Stable stringify: object keys sorted at every level, so the same report
// always hashes identically regardless of key insertion order. Primitive
// omission follows JSON.stringify: undefined object fields disappear and
// undefined array entries become null.
export function canonicalJson(value) {
  const active = new Set();
  function encode(item) {
    if (item === null || typeof item === 'number' || typeof item === 'boolean' || typeof item === 'string') {
      return JSON.stringify(item);
    }
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') return undefined;
    if (typeof item === 'bigint') throw new TypeError('Canonical JSON Cannot Encode BigInt');
    if (typeof item !== 'object') return JSON.stringify(item);
    if (active.has(item)) throw new TypeError('Canonical JSON Input Must Be Acyclic');
    active.add(item);
    try {
      if (Array.isArray(item)) {
        return '[' + item.map((entry) => {
          const encoded = encode(entry);
          return encoded === undefined ? 'null' : encoded;
        }).join(',') + ']';
      }
      const parts = [];
      for (const key of Object.keys(item).sort()) {
        const encoded = encode(item[key]);
        if (encoded !== undefined) parts.push(JSON.stringify(key) + ':' + encoded);
      }
      return '{' + parts.join(',') + '}';
    } finally {
      active.delete(item);
    }
  }
  return encode(value);
}

// ---------------------------------------------------------------
// Seal and verify
// ---------------------------------------------------------------

export const SEAL_PREFIX = 'sha256:';

// Append a detached trailer line carrying the SHA-256 of the text above it.
// One mechanism covers every export format: verification is a pure text
// operation and needs no JSON or CSV parsing.
export function sealText(text) {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return body + '\n' + SEAL_PREFIX + sha256Hex(body) + '\n';
}

export function stripSeal(text) {
  const lines = String(text).split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.length && lines[lines.length - 1].startsWith(SEAL_PREFIX)) {
    return { body: lines.slice(0, -1).join('\n'), digest: lines[lines.length - 1].slice(SEAL_PREFIX.length) };
  }
  return { body: lines.join('\n'), digest: null };
}

// Recompute the digest of a sealed export and compare. Returns an explicit
// verdict object so the UI and tests can show exactly what failed.
export function verifySealedText(text) {
  const { body, digest } = stripSeal(text);
  if (!digest || !/^[0-9a-f]{64}$/.test(digest)) {
    return { ok: false, digest: digest || null, recomputed: null, reason: 'missing or malformed digest' };
  }
  const recomputed = sha256Hex(body);
  return { ok: recomputed === digest, digest, recomputed, reason: recomputed === digest ? 'intact' : 'digest mismatch' };
}

// ---------------------------------------------------------------
// Report building
// ---------------------------------------------------------------

const REASON_LABELS = {
  'per.tx.cap': 'Over Per Charge Cap',
  'velocity.count': 'Hourly Count Window',
  'daily.ceiling': 'Daily Spend Ceiling',
  'merchant.allowlist': 'Merchant Not Allowlisted',
  'idempotency.replay': 'Idempotency Key Reused',
  'session.revoked': 'Session Revoked',
  'intake.malformed': 'Malformed Attempt',
  'intake.cents': 'Invalid Cent Amount',
  'intake.key': 'Missing Idempotency Key',
  'intake.minute': 'Missing Minute',
  'intake.merchant': 'Missing Merchant',
  'intake.session': 'Missing Session'
};

export function reasonLabel(reason) {
  return REASON_LABELS[reason] || reason;
}

// A flat, deterministic report object from a lab evaluation. generatedAt is
// fixed to the scenario day, not the wall clock, so exporting the same run
// twice yields byte identical text and an identical digest.
export function buildReport(lab) {
  const run = lab.run;
  return {
    schema: 'agentpay/spend-audit-v1',
    scenarioDay: '2026-01-15',
    horizonMinutes: DAY_MINUTES,
    policy: lab.policyId,
    policyName: lab.policyName,
    summary: {
      blockedAttacks: lab.blockedAttacks,
      attacksTotal: lab.attacksTotal,
      capitalProtectedPct: lab.capitalProtectedPct,
      legitPassRatePct: lab.legit.passRatePct,
      attemptedCents: lab.conservation.attemptedCents,
      approvedCents: lab.conservation.approvedCents,
      blockedCents: lab.conservation.blockedCents,
      conservationExact: lab.conservation.exact
    },
    attacks: lab.attacks.map((a) => ({
      id: a.id, name: a.name, stopped: a.stopped,
      attemptedCents: a.attemptedCents, approvedCents: a.approvedCents,
      approvedCount: a.approvedCount, attempts: a.attempts,
      reasons: a.reasons
    })),
    attempts: run.results.map((r) => ({
      seq: r.seq, minute: r.minute, clock: minuteClock(r.minute),
      kind: r.kind, attack: r.attack, merchantId: r.merchantId,
      merchantLabel: r.merchantLabel, cents: r.cents,
      key: r.key, sessionId: r.sessionId,
      decision: r.decision, reasons: r.reasons
    }))
  };
}

export function reportJson(report) {
  return JSON.stringify({ ...report, integrity: { algorithm: 'SHA-256', scope: 'sealed text body', keyed: false } }, null, 2);
}

// ---------------------------------------------------------------
// CSV
// ---------------------------------------------------------------

// Spreadsheet formula metacharacters: a leading = + - @ or a leading
// whitespace control can make a spreadsheet evaluate a cell. Prefixing with
// a single quote neutralizes the cell without changing what a human reads.
const FORMULA_RE = /^[\s]*[=+\-@\t\r]/;
export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (FORMULA_RE.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function reportCsv(report) {
  const lines = [];
  lines.push('section,field,value');
  lines.push(['summary', 'policy', report.policy].map(csvCell).join(','));
  lines.push(['summary', 'policy name', report.policyName].map(csvCell).join(','));
  lines.push(['summary', 'blocked attacks', report.summary.blockedAttacks + ' of ' + report.summary.attacksTotal].map(csvCell).join(','));
  lines.push(['summary', 'capital protected pct', report.summary.capitalProtectedPct].map(csvCell).join(','));
  lines.push(['summary', 'legit pass rate pct', report.summary.legitPassRatePct].map(csvCell).join(','));
  lines.push(['summary', 'attempted cents', report.summary.attemptedCents].map(csvCell).join(','));
  lines.push(['summary', 'approved cents', report.summary.approvedCents].map(csvCell).join(','));
  lines.push(['summary', 'blocked cents', report.summary.blockedCents].map(csvCell).join(','));
  lines.push(['summary', 'conservation exact', report.summary.conservationExact].map(csvCell).join(','));
  lines.push('');
  lines.push('seq,clock,kind,attack,merchant id,merchant,usd,cents,key,session,decision,reasons');
  for (const a of report.attempts) {
    lines.push([
      a.seq, a.clock, a.kind, a.attack || '', a.merchantId, a.merchantLabel,
      centsUsd(a.cents), a.cents, a.key, a.sessionId, a.decision,
      a.reasons.map(reasonLabel).join('; ')
    ].map(csvCell).join(','));
  }
  lines.push('');
  lines.push(['integrity', 'algorithm', 'SHA-256, unkeyed tamper detection digest'].map(csvCell).join(','));
  return lines.join('\n');
}

// ---------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------

export function reportMarkdown(report) {
  const L = [];
  L.push('# AgentPay Spend Audit Report');
  L.push('');
  L.push('Scenario day ' + report.scenarioDay + ', policy ' + report.policyName + ' (' + report.policy + ').');
  L.push('');
  L.push('## Summary');
  L.push('');
  L.push('| Metric | Value |');
  L.push('| --- | --- |');
  L.push('| Blocked attacks | ' + report.summary.blockedAttacks + ' of ' + report.summary.attacksTotal + ' |');
  L.push('| Capital protected | ' + report.summary.capitalProtectedPct + '% |');
  L.push('| Legitimate pass rate | ' + report.summary.legitPassRatePct + '% |');
  L.push('| Attempted | ' + centsUsd(report.summary.attemptedCents) + ' |');
  L.push('| Approved | ' + centsUsd(report.summary.approvedCents) + ' |');
  L.push('| Blocked | ' + centsUsd(report.summary.blockedCents) + ' |');
  L.push('| Conservation exact | ' + (report.summary.conservationExact ? 'yes' : 'no') + ' |');
  L.push('');
  L.push('## Attacks');
  L.push('');
  L.push('| Attack | Verdict | Approved | Attempted | Reasons |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const a of report.attacks) {
    L.push('| ' + a.name + ' | ' + (a.stopped ? 'Stopped' : 'Through') + ' | ' +
      centsUsd(a.approvedCents) + ' | ' + centsUsd(a.attemptedCents) + ' | ' +
      (a.reasons.length ? a.reasons.map(reasonLabel).join(', ') : 'none') + ' |');
  }
  L.push('');
  L.push('## Attempt Log');
  L.push('');
  L.push('| Seq | Clock | Kind | Merchant | Amount | Decision | Reasons |');
  L.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const a of report.attempts) {
    L.push('| ' + a.seq + ' | ' + a.clock + ' | ' + a.kind + ' | ' + a.merchantLabel +
      ' | ' + centsUsd(a.cents) + ' | ' + a.decision + ' | ' +
      (a.reasons.length ? a.reasons.map(reasonLabel).join(', ') : 'none') + ' |');
  }
  L.push('');
  L.push('## Integrity');
  L.push('');
  L.push('The trailer line below carries an unkeyed SHA-256 digest of this');
  L.push('document. It detects edits after export; it is not a signature and');
  L.push('proves nothing about authorship.');
  return L.join('\n');
}

// ---------------------------------------------------------------
// Bookmark codec (#ap=)
// ---------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text) {
  for (const ch of text) {
    if (!B64.includes(ch)) throw new RangeError('Bad Base64url Character');
  }
  let b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Encode the lab selection as a strict bookmark payload. Only two fields
// exist: policy and attack. Anything else is a different object and will be
// rejected on decode.
export function encodeBookmark(state) {
  const policy = POLICY_IDS.includes(state && state.policy) ? state.policy : POLICY_IDS[0];
  const attack = state && (state.attack === 'all' || ATTACK_IDS.includes(state.attack)) ? state.attack : 'all';
  return 'ap=' + b64urlEncode(JSON.stringify({ v: 1, p: policy, a: attack }));
}

// Decode a bookmark hash. Accepts 'ap=...' or '#ap=...'. Returns null on any
// anomaly: bad base64, bad JSON, wrong version, unknown fields, unknown ids.
export function decodeBookmark(hash) {
  if (typeof hash !== 'string') return null;
  const payload = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!payload.startsWith('ap=')) return null;
  try {
    const obj = JSON.parse(b64urlDecode(payload.slice(3)));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const keys = Object.keys(obj).sort();
    if (keys.join(',') !== 'a,p,v') return null;
    if (obj.v !== 1) return null;
    if (!POLICY_IDS.includes(obj.p)) return null;
    if (!(obj.a === 'all' || ATTACK_IDS.includes(obj.a))) return null;
    return { policy: obj.p, attack: obj.a };
  } catch (err) {
    return null;
  }
}
