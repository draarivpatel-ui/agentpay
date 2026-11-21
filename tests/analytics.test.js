import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  policyInvariantSweep, velocityBoundaryProof, ledgerTamperProof,
  agentDeterminismProof, decisionMatrix, verificationBundle
} from '../js/analytics.js';
import { evaluatePolicies, riskScore, normalizeProposal, velocityFor, REVIEW_THRESHOLD, TIERS } from '../js/engine.js';
import { verifyChain, append, diff, hashFor } from '../js/ledger.js';
import { runAgent, CATALOG } from '../js/agent.js';
import { defaultPolicies, seedAudit } from '../js/data.js';

// ---------------------------------------------------------------
// Section 1: policy invariant sweep
// ---------------------------------------------------------------
test('AN 01: the policy sweep covers the full catalog and passes every case', () => {
  const s = policyInvariantSweep();
  assert.equal(s.merchants, CATALOG.length);
  assert.equal(s.tiers, 4);
  assert.equal(s.amounts, 5);
  assert.equal(s.velocityCounts, 4);
  assert.equal(s.checked, CATALOG.length * 4 * 5 * 4);
  assert.equal(s.passing, s.checked);
  assert.equal(s.allPass, true);
  assert.equal(s.failures.length, 0);
});

test('AN 02: every swept score is inside the zero to one hundred band', () => {
  for (const r of policyInvariantSweep().rows) {
    assert.ok(r.score >= 0 && r.score <= 100);
  }
});

test('AN 03: every swept decision is one of the three documented outcomes', () => {
  const allowed = new Set(['approved', 'review', 'blocked']);
  for (const r of policyInvariantSweep().rows) assert.ok(allowed.has(r.decision));
});

test('AN 04: a block verdict wins regardless of the composite score', () => {
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const p = { name: 'Hard Block', action: 'block', maxAmount: 100, merchant: '*', category: '*', trustTierMin: 'guest' };
  const proposal = normalizeProposal({ merchant: 'Circuit Lane', category: 'Electronics', amount: 500, tier: 'premium', ts: now });
  const ev = evaluatePolicies([p], proposal, []);
  const score = riskScore(proposal, ev);
  assert.equal(ev.hits.some(h => h.severity === 'block'), true);
  assert.equal(score.decision, 'blocked');
  // The same proposal with an allow policy approves, proving the verdict,
  // not the score, is what blocks it.
  const allow = { name: 'Allow All', action: 'allow', maxAmount: 100000, merchant: '*', category: '*', trustTierMin: 'guest' };
  const clean = riskScore(proposal, evaluatePolicies([allow], proposal, []));
  assert.equal(clean.decision, 'approved');
});

test('AN 05: the sweep is deterministic across two calls', () => {
  const a = policyInvariantSweep({ amounts: [20, 800], tiers: ['guest', 'premium'], historyCounts: [0, 5] });
  const b = policyInvariantSweep({ amounts: [20, 800], tiers: ['guest', 'premium'], historyCounts: [0, 5] });
  assert.equal(JSON.stringify(a.rows), JSON.stringify(b.rows));
});

// ---------------------------------------------------------------
// Section 2: velocity boundary proof
// ---------------------------------------------------------------
test('AN 06: all seven velocity boundary cases pass', () => {
  const v = velocityBoundaryProof();
  assert.equal(v.checked, 7);
  assert.equal(v.passing, 7);
  assert.equal(v.allPass, true);
});

test('AN 07: the cutoff is exclusive and the proposal timestamp is inclusive', () => {
  const v = velocityBoundaryProof();
  const atCutoff = v.rows.find(r => r.label === 'exactly at cutoff');
  const atTs = v.rows.find(r => r.label === 'at proposal timestamp');
  assert.equal(atCutoff.count, 0);
  assert.equal(atTs.count, 1);
});

test('AN 08: future entries and other merchants are excluded', () => {
  const v = velocityBoundaryProof();
  for (const label of ['future entry', 'other merchant', 'malformed entry']) {
    const r = v.rows.find(x => x.label === label);
    assert.equal(r.count, 0, label);
    assert.equal(r.spend, 0, label);
  }
});

test('AN 09: a wider window captures entries a narrower one misses', () => {
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const proposal = { merchant: 'Bean Pipeline', category: 'Food', amount: 10, tier: 'guest', ts: now };
  const history = [{ ts: now - 90 * 60000, merchant: 'Bean Pipeline', amount: 40 }];
  assert.equal(velocityFor(history, proposal, 60).count, 0);
  assert.equal(velocityFor(history, proposal, 120).count, 1);
});

// ---------------------------------------------------------------
// Section 3: ledger tamper proof
// ---------------------------------------------------------------
test('AN 10: the ledger tamper proof passes all checks', () => {
  const l = ledgerTamperProof();
  assert.equal(l.intact, true);
  assert.equal(l.inputUnchanged, true);
  assert.equal(l.seqOk, true);
  assert.equal(l.linkOk, true);
  assert.equal(l.hashOk, true);
  assert.equal(l.diffOk, true);
  assert.equal(l.allPass, true);
});

test('AN 11: every one of the nine field mutations is rejected', () => {
  const l = ledgerTamperProof();
  assert.equal(l.tamperChecked, 9);
  assert.equal(l.tamperRejected, 9);
  for (const r of l.tamperRows) assert.equal(r.rejected, true, r.field);
});

test('AN 12: append never mutates the array it receives', () => {
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const entries = seedAudit(now);
  const snapshot = JSON.stringify(entries);
  const next = append(entries, { ts: now, actor: 'owner', action: 'decision.approved', entity: 'order:X', before: null, after: { status: 'Approved' } });
  assert.equal(JSON.stringify(entries), snapshot);
  assert.equal(next.length, entries.length + 1);
  assert.equal(verifyChain(next), true);
});

test('AN 13: diff reports added, removed and changed fields exactly', () => {
  const d = diff({ keep: 1, change: 2, remove: 3 }, { keep: 1, change: 9, add: 4 });
  assert.equal(d.length, 3);
  assert.deepEqual(d.map(x => x.field), ['add', 'change', 'remove']);
  assert.equal(d.find(x => x.field === 'change').kind, 'changed');
  assert.equal(d.find(x => x.field === 'add').kind, 'added');
  assert.equal(d.find(x => x.field === 'remove').kind, 'removed');
});

test('AN 14: hashFor is stable and length eight hex', () => {
  assert.match(hashFor('abc'), /^[0-9a-f]{8}$/);
  assert.equal(hashFor('abc'), hashFor('abc'));
  assert.notEqual(hashFor('abc'), hashFor('abd'));
});

// ---------------------------------------------------------------
// Section 4: agent determinism
// ---------------------------------------------------------------
test('AN 15: the agent determinism proof passes', () => {
  const a = agentDeterminismProof();
  assert.equal(a.merchants, CATALOG.length);
  assert.equal(a.uniqueMerchants, CATALOG.length);
  assert.equal(a.checked, 3);
  assert.equal(a.allPass, true);
});

test('AN 16: each seed run is identical and a different seed differs', () => {
  const t0 = Date.UTC(2026, 9, 23, 12, 0, 0);
  for (const count of [3, 5, 8]) {
    assert.deepEqual(runAgent(7, count, t0), runAgent(7, count, t0));
    assert.notDeepEqual(runAgent(7, count, t0), runAgent(8, count, t0));
  }
});

test('AN 17: proposal timestamps are strictly increasing', () => {
  const t0 = Date.UTC(2026, 9, 23, 12, 0, 0);
  const batch = runAgent(3, 8, t0);
  for (let i = 1; i < batch.length; i++) assert.ok(batch[i].ts > batch[i - 1].ts);
});

// ---------------------------------------------------------------
// Section 5: decision matrix
// ---------------------------------------------------------------
test('AN 18: the decision matrix covers every tier and amount', () => {
  const d = decisionMatrix();
  assert.equal(d.checked, TIERS.length * 4);
  assert.equal(d.passing, d.checked);
  assert.equal(d.allPass, true);
});

test('AN 19: unmatched spend is always routed to review', () => {
  for (const r of decisionMatrix().rows) assert.equal(r.noMatchReview, true);
});

test('AN 20: default policies normalize to five enabled policies', () => {
  const p = defaultPolicies();
  assert.equal(p.length, 5);
  for (const policy of p) assert.equal(policy.enabled, true);
});

// ---------------------------------------------------------------
// Section 6: verification bundle
// ---------------------------------------------------------------
test('AN 21: every self check in the bundle is true', () => {
  const b = verificationBundle();
  for (const [k, v] of Object.entries(b.selfChecks)) assert.equal(v, true, k);
  assert.equal(b.allChecksPass, true);
});

test('AN 22: the bundle is deterministic byte for byte in JSON', () => {
  assert.equal(JSON.stringify(verificationBundle()), JSON.stringify(verificationBundle()));
});

test('AN 23: the bundle declares its schema and source module', () => {
  const b = verificationBundle();
  assert.equal(b.schema, 'agentpay/verification-v2');
  assert.equal(b.generatedBy, 'js/analytics.js');
});

test('AN 24: the bundle carries all five analysis summaries', () => {
  const b = verificationBundle();
  assert.equal(b.policy.checked, 800);
  assert.equal(b.velocity.checked, 7);
  assert.equal(b.ledger.tamperChecked, 9);
  assert.equal(b.agent.checked, 3);
  assert.equal(b.decisions.checked, 16);
});

test('AN 25: the bundle records real engine constants', () => {
  const b = verificationBundle();
  assert.deepEqual(b.constants.tiers, TIERS);
  assert.equal(b.constants.reviewThreshold, REVIEW_THRESHOLD);
  assert.equal(b.constants.tierRanks.premium, 3);
});

test('AN 26: no live checkout is claimed', () => {
  assert.equal(verificationBundle().selfChecks.noLiveCheckout, true);
});
