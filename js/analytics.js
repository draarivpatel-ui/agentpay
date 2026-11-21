// AgentPay analytics layer.
// Pure, deterministic verification computations over the policy engine, the
// hash chained audit ledger and the seeded shopping agent. Nothing here reads
// the clock, generates randomness or touches the network: every input is
// supplied by the caller or derived from a fixed seed.
// The findings describe this implementation over synthetic data, not any real
// merchant, transaction or fraud model.

import {
  ACTIONS, TIERS, TIER_RANK, BASE_SCORE, REVIEW_THRESHOLD,
  normalizePolicy, normalizeProposal, evaluatePolicies, riskScore, velocityFor
} from './engine.js';
import { append, verifyChain, hashFor, diff } from './ledger.js';
import { runAgent, CATALOG, AGENT_NAME } from './agent.js';
import { defaultPolicies, seedAudit } from './data.js';
import { isWired } from './checkout.js';

// ---------------------------------------------------------------
// Module 1: policy engine invariant sweep
// ---------------------------------------------------------------

// Exhaustively exercise every merchant, category, trust tier and a sweep of
// amounts and velocity counts. For each combination, confirm deterministic
// evaluation, score bounds, and the documented decision precedence: a block
// hit always blocks, a review hit always reviews, and a clean high score
// approves.
export function policyInvariantSweep(options) {
  const opts = options || {};
  const policies = opts.policies || defaultPolicies().map(normalizePolicy);
  const amounts = opts.amounts || [12, 60, 250, 900, 1800];
  const tiers = opts.tiers || TIERS.slice();
  const historyCounts = opts.historyCounts || [0, 3, 6, 10];
  const now = opts.now === undefined ? Date.UTC(2026, 9, 23, 12, 0, 0) : opts.now;
  const rows = [];
  const failures = [];
  let checked = 0, blocked = 0, review = 0, approved = 0;

  for (const entry of CATALOG) {
    for (const tier of tiers) {
      for (const amount of amounts) {
        for (const count of historyCounts) {
          const proposal = normalizeProposal({
            merchant: entry.merchant, category: entry.category,
            amount, tier, ts: now, currency: 'USD'
          });
          const history = [];
          for (let i = 0; i < count; i++) {
            history.push({ ts: now - (i + 1) * 60000, merchant: entry.merchant, amount: 30 });
          }
          const evaluation = evaluatePolicies(policies, proposal, history);
          const score = riskScore(proposal, evaluation);
          const again = riskScore(proposal, evaluatePolicies(policies, proposal, history));
          const deterministic = JSON.stringify(evaluation) === JSON.stringify(evaluatePolicies(policies, proposal, history)) &&
            score.score === again.score && score.decision === again.decision;
          const bounded = score.score >= 0 && score.score <= 100;
          const hasBlock = evaluation.hits.some(h => h.severity === 'block');
          const hasReview = evaluation.hits.some(h => h.severity === 'review');
          const precedenceOk = hasBlock ? score.decision === 'blocked'
            : hasReview ? score.decision === 'review'
              : (score.score < REVIEW_THRESHOLD ? score.decision === 'review' : score.decision === 'approved');
          const ok = deterministic && bounded && precedenceOk &&
            ['blocked', 'review', 'approved'].includes(score.decision);
          if (!ok) failures.push({ merchant: entry.merchant, category: entry.category, tier, amount, count, evaluation, score });
          checked += 1;
          if (score.decision === 'blocked') blocked += 1;
          else if (score.decision === 'review') review += 1;
          else approved += 1;
          rows.push({
            merchant: entry.merchant, category: entry.category, tier, amount,
            velocityCount: count, matched: evaluation.matched, hits: evaluation.hits.length,
            score: score.score, decision: score.decision, ok
          });
        }
      }
    }
  }
  return {
    merchants: CATALOG.length, tiers: tiers.length, amounts: amounts.length,
    velocityCounts: historyCounts.length, checked, blocked, review, approved,
    passing: rows.filter(r => r.ok).length, failures, allPass: failures.length === 0,
    rows
  };
}

// ---------------------------------------------------------------
// Module 2: velocity sliding window boundary proof
// ---------------------------------------------------------------

// The cutoff is exclusive: an entry exactly windowMinutes old has left the
// window, an entry at the proposal timestamp is still in it, entries after
// the proposal are ignored, and other merchants are ignored.
export function velocityBoundaryProof() {
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const proposal = { merchant: 'Northwind Supplies', category: 'Office', amount: 100, tier: 'guest', ts: now };
  const windowMinutes = 60;
  const cutoff = now - windowMinutes * 60000;
  const cases = [
    { label: 'at proposal timestamp', ts: now, merchant: 'Northwind Supplies', amount: 50, expectCount: 1, expectSpend: 50 },
    { label: 'one ms inside cutoff', ts: cutoff + 1, merchant: 'Northwind Supplies', amount: 20, expectCount: 1, expectSpend: 20 },
    { label: 'exactly at cutoff', ts: cutoff, merchant: 'Northwind Supplies', amount: 20, expectCount: 0, expectSpend: 0 },
    { label: 'one ms after cutoff', ts: cutoff - 1, merchant: 'Northwind Supplies', amount: 20, expectCount: 0, expectSpend: 0 },
    { label: 'future entry', ts: now + 60000, merchant: 'Northwind Supplies', amount: 20, expectCount: 0, expectSpend: 0 },
    { label: 'other merchant', ts: now - 1000, merchant: 'Circuit Lane', amount: 20, expectCount: 0, expectSpend: 0 },
    { label: 'malformed entry', ts: 'bad', merchant: 'Northwind Supplies', amount: 20, expectCount: 0, expectSpend: 0 }
  ];
  const rows = cases.map(c => {
    const v = velocityFor([{ ts: c.ts, merchant: c.merchant, amount: c.amount }], proposal, windowMinutes);
    return { label: c.label, count: v.count, spend: v.spend, cutoff: v.cutoff,
      ok: v.count === c.expectCount && v.spend === c.expectSpend && v.cutoff === cutoff };
  });
  return { windowMinutes, cutoff, checked: rows.length, passing: rows.filter(r => r.ok).length,
    allPass: rows.every(r => r.ok), rows };
}

// ---------------------------------------------------------------
// Module 3: audit ledger tamper proof
// ---------------------------------------------------------------

// Build a real chain with append(), verify it, then mutate each field of one
// record and confirm verifyChain rejects every mutation. Also confirm append
// never mutates its input and diff reports the exact added, removed and
// changed fields.
export function ledgerTamperProof(options) {
  const opts = options || {};
  const now = opts.now === undefined ? Date.UTC(2026, 9, 23, 12, 0, 0) : opts.now;
  let entries = seedAudit(now);
  const before = entries.length;
  const frozenCopy = entries.slice();
  entries = append(entries, {
    ts: now, actor: 'owner', action: 'decision.approved', entity: 'order:SIM-TEST',
    before: { status: 'Pending', score: 70 }, after: { status: 'Approved', score: 70 }
  });
  const intact = verifyChain(entries);
  const inputUnchanged = frozenCopy.length === before &&
    JSON.stringify(frozenCopy) === JSON.stringify(entries.slice(0, before));
  const seq = entries.map(e => e.seq);
  const seqOk = seq.every((s, i) => s === i + 1);
  const linkOk = entries.every((e, i) => e.prevHash === (i === 0 ? 'genesis' : entries[i - 1].hash));
  const hashOk = entries.every(e => e.hash === hashFor(JSON.stringify({
    seq: e.seq, ts: e.ts, actor: e.actor, action: e.action, entity: e.entity,
    before: e.before, after: e.after, prevHash: e.prevHash
  })));

  const target = entries.length - 1;
  const mutations = [
    { field: 'actor', value: 'intruder' },
    { field: 'action', value: 'decision.rejected' },
    { field: 'entity', value: 'order:SIM-OTHER' },
    { field: 'ts', value: now + 1 },
    { field: 'hash', value: 'deadbeef' },
    { field: 'prevHash', value: 'genesis' },
    { field: 'seq', value: 99 },
    { field: 'after', value: { status: 'Blocked' } },
    { field: 'injected', value: 'smuggled' }
  ];
  const tamperRows = mutations.map(m => {
    const copy = entries.map(e => ({ ...e }));
    copy[target][m.field] = m.value;
    const rejected = verifyChain(copy) === false;
    return { field: m.field, rejected };
  });

  const d = diff({ a: 1, b: 2 }, { a: 1, b: 3, c: 4 });
  const diffOk = d.length === 2 &&
    d.some(x => x.field === 'b' && x.kind === 'changed' && x.from === 2 && x.to === 3) &&
    d.some(x => x.field === 'c' && x.kind === 'added' && x.from === null && x.to === 4);

  return {
    entries: entries.length, intact, inputUnchanged, seqOk, linkOk, hashOk,
    tamperChecked: tamperRows.length, tamperRejected: tamperRows.filter(r => r.rejected).length,
    tamperRows, diffOk,
    allPass: intact && inputUnchanged && seqOk && linkOk && hashOk &&
      tamperRows.every(r => r.rejected) && diffOk
  };
}

// ---------------------------------------------------------------
// Module 4: seeded agent determinism and catalog coverage
// ---------------------------------------------------------------

export function agentDeterminismProof() {
  const t0 = Date.UTC(2026, 9, 23, 12, 0, 0);
  const counts = [3, 5, 8];
  const rows = counts.map(count => {
    const a = runAgent(7, count, t0);
    const b = runAgent(7, count, t0);
    const c = runAgent(8, count, t0);
    const shapeOk = a.every(p => typeof p.id === 'string' && p.agent === AGENT_NAME &&
      p.amount > 0 && Number.isFinite(p.ts) && typeof p.merchant === 'string' &&
      typeof p.category === 'string' && TIERS.includes(p.tier));
    const monotoneTs = a.every((p, i) => i === 0 || p.ts > a[i - 1].ts);
    return {
      count, deterministic: JSON.stringify(a) === JSON.stringify(b),
      seedSensitive: JSON.stringify(a) !== JSON.stringify(c),
      shapeOk, monotoneTs,
      ok: a.length === count && JSON.stringify(a) === JSON.stringify(b) &&
        JSON.stringify(a) !== JSON.stringify(c) && shapeOk && monotoneTs
    };
  });
  const categories = new Set(CATALOG.map(c => c.category));
  const merchants = new Set(CATALOG.map(c => c.merchant));
  return {
    merchants: CATALOG.length, uniqueMerchants: merchants.size,
    categories: categories.size, checked: rows.length,
    allPass: rows.every(r => r.ok) && merchants.size === CATALOG.length,
    rows
  };
}

// ---------------------------------------------------------------
// Module 5: exhaustive decision matrix
// ---------------------------------------------------------------

// A compact grid proving that policy verdict always wins over the composite
// score, and that no.match routes unmatched spend to review.
export function decisionMatrix() {
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const amounts = [20, 100, 600, 1600];
  const tiers = TIERS.slice();
  const rows = [];
  let checked = 0;
  for (const tier of tiers) {
    for (const amount of amounts) {
      const p = normalizePolicy({
        name: 'Block Ceiling', action: 'block', maxAmount: 500,
        merchant: '*', category: '*', windowMinutes: 60, maxTxPerWindow: 5,
        allowedHours: [0, 24], trustTierMin: 'guest'
      });
      const proposal = normalizeProposal({ merchant: 'Circuit Lane', category: 'Electronics', amount, tier, ts: now });
      const ev = evaluatePolicies([p], proposal, []);
      const score = riskScore(proposal, ev);
      const blockHit = ev.hits.some(h => h.severity === 'block');
      const verdictWins = blockHit ? score.decision === 'blocked' : true;
      const noMatch = evaluatePolicies([], proposal, []);
      const noMatchReview = noMatch.decision === 'review' && noMatch.hits[0].rule === 'no.match';
      rows.push({ tier, amount, blockHit, decision: score.decision, score: score.score,
        verdictWins, noMatchReview, ok: verdictWins && noMatchReview });
      checked += 1;
    }
  }
  return { checked, passing: rows.filter(r => r.ok).length,
    allPass: rows.every(r => r.ok), rows };
}

// ---------------------------------------------------------------
// Module 6: reproducible verification bundle
// ---------------------------------------------------------------

export function verificationBundle() {
  const policy = policyInvariantSweep();
  const velocity = velocityBoundaryProof();
  const ledger = ledgerTamperProof();
  const agent = agentDeterminismProof();
  const decisions = decisionMatrix();
  const checks = {
    policySweepAllPass: policy.allPass,
    velocityBoundariesExact: velocity.allPass,
    ledgerChainIntact: ledger.intact,
    ledgerTamperAlwaysDetected: ledger.tamperRows.every(r => r.rejected),
    ledgerAppendPure: ledger.inputUnchanged,
    agentDeterministic: agent.allPass,
    decisionVerdictWins: decisions.allPass,
    scoreBoundedEveryCase: policy.rows.every(r => r.score >= 0 && r.score <= 100),
    noLiveCheckout: isWired() === false
  };
  return {
    schema: 'agentpay/verification-v2',
    generatedBy: 'js/analytics.js',
    selfChecks: checks,
    allChecksPass: Object.values(checks).every(v => v === true),
    policy: { checked: policy.checked, passing: policy.passing, blocked: policy.blocked,
      review: policy.review, approved: policy.approved, merchants: policy.merchants },
    velocity: { checked: velocity.checked, passing: velocity.passing, cutoff: velocity.cutoff },
    ledger: { entries: ledger.entries, tamperChecked: ledger.tamperChecked,
      tamperRejected: ledger.tamperRejected },
    agent: { merchants: agent.merchants, categories: agent.categories, checked: agent.checked },
    decisions: { checked: decisions.checked, passing: decisions.passing },
    constants: { actions: ACTIONS.slice(), tiers: TIERS.slice(), baseScore: BASE_SCORE,
      reviewThreshold: REVIEW_THRESHOLD, tierRanks: { ...TIER_RANK } },
    decisionRows: decisions.rows.map(r => ({ tier: r.tier, amount: r.amount, decision: r.decision, score: r.score }))
  };
}
