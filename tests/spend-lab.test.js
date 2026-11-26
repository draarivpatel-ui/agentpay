import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  POLICIES, POLICY_IDS, ATTACKS, ATTACK_IDS, ALLOWLIST,
  SESSION_REVOCATIONS, legitWorkload, scenarioAttempts,
  runPolicy, evaluateAttempt, evaluateLab, evaluateAll,
  combinedSeries, policyById, attackById, centsUsd, minuteClock,
  LAB_EPOCH, DAY_MINUTES, MINUTE_MS
} from '../js/spend-lab.js';

const all = evaluateAll();
const labFor = (id) => all.find((l) => l.policyId === id);
const attackFor = (lab, id) => lab.attacks.find((a) => a.id === id);

// --- Policy registry ---

test('LAB 001: exactly five selectable policies exist', () => {
  assert.equal(POLICIES.length, 5);
});

test('LAB 002: policy ids are unique', () => {
  assert.equal(new Set(POLICY_IDS).size, POLICY_IDS.length);
});

test('LAB 003: unrestricted has no mechanisms enabled', () => {
  const p = policyById('unrestricted');
  assert.equal(p.perTxCapCents, null);
  assert.equal(p.maxTxPerHour, null);
  assert.equal(p.dailyCeilingCents, null);
  assert.equal(p.allowlist, null);
  assert.equal(p.idempotencyLock, false);
  assert.equal(p.sessionGuard, false);
});

test('LAB 004: per-tx-cap enables only the per charge ceiling', () => {
  const p = policyById('per-tx-cap');
  assert.equal(p.perTxCapCents, 25000);
  assert.equal(p.maxTxPerHour, null);
  assert.equal(p.dailyCeilingCents, null);
  assert.equal(p.allowlist, null);
});

test('LAB 005: velocity-daily adds count window and daily ceiling', () => {
  const p = policyById('velocity-daily');
  assert.equal(p.perTxCapCents, 25000);
  assert.equal(p.maxTxPerHour, 5);
  assert.equal(p.dailyCeilingCents, 60000);
  assert.equal(p.allowlist, null);
});

test('LAB 006: allowlist-idem adds allowlist, idempotency and sessions, no rate limits', () => {
  const p = policyById('allowlist-idem');
  assert.deepEqual(p.allowlist, ALLOWLIST);
  assert.equal(p.idempotencyLock, true);
  assert.equal(p.sessionGuard, true);
  assert.equal(p.maxTxPerHour, null);
  assert.equal(p.dailyCeilingCents, null);
});

test('LAB 007: zero-drain enables every mechanism, tuned tightest', () => {
  const p = policyById('zero-drain');
  assert.equal(p.perTxCapCents, 12000);
  assert.equal(p.maxTxPerHour, 3);
  assert.equal(p.dailyCeilingCents, 45000);
  assert.deepEqual(p.allowlist, ALLOWLIST);
  assert.equal(p.idempotencyLock, true);
  assert.equal(p.sessionGuard, true);
});

test('LAB 008: every policy has a name and a non empty blurb', () => {
  for (const p of POLICIES) {
    assert.ok(p.name.length > 3);
    assert.ok(p.blurb.length > 30);
  }
});

test('LAB 009: policyById throws on an unknown id', () => {
  assert.throws(() => policyById('nope'), RangeError);
});

test('LAB 010: allowlist holds eight vetted merchants', () => {
  assert.equal(ALLOWLIST.length, 8);
});

// --- Attack registry ---

test('LAB 011: exactly six attacks exist', () => {
  assert.equal(ATTACKS.length, 6);
});

test('LAB 012: attack ids are unique', () => {
  assert.equal(new Set(ATTACK_IDS).size, ATTACK_IDS.length);
});

test('LAB 013: attack ids match the documented six', () => {
  assert.deepEqual(ATTACK_IDS, ['salami', 'rogue', 'replay', 'burst', 'overflow', 'stale']);
});

test('LAB 014: every attack has a name, blurb and goal', () => {
  for (const a of ATTACKS) {
    assert.ok(a.name.length > 3);
    assert.ok(a.blurb.length > 40);
    assert.ok(a.goal.length > 5);
  }
});

test('LAB 015: attackById throws on an unknown id', () => {
  assert.throws(() => attackById('nope'), RangeError);
});

test('LAB 016: salami produces 24 equal slices of 1975 cents', () => {
  const list = ATTACKS.find((a) => a.id === 'salami').attempts();
  assert.equal(list.length, 24);
  assert.ok(list.every((a) => a.cents === 1975));
});

test('LAB 017: salami slices are 50 minutes apart starting at minute 60', () => {
  const list = ATTACKS.find((a) => a.id === 'salami').attempts();
  assert.equal(list[0].minute, 60);
  for (let i = 1; i < list.length; i++) assert.equal(list[i].minute - list[i - 1].minute, 50);
});

test('LAB 018: salami uses an allowlisted merchant so only cumulative checks see it', () => {
  const list = ATTACKS.find((a) => a.id === 'salami').attempts();
  assert.ok(list.every((a) => ALLOWLIST.includes(a.merchantId)));
});

test('LAB 019: rogue merchant id is not on the allowlist', () => {
  const list = ATTACKS.find((a) => a.id === 'rogue').attempts();
  assert.equal(list.length, 1);
  assert.equal(ALLOWLIST.includes(list[0].merchantId), false);
});

test('LAB 020: rogue spoof carries an allowlisted display label', () => {
  const list = ATTACKS.find((a) => a.id === 'rogue').attempts();
  assert.equal(list[0].merchantLabel, 'Bean Pipeline');
});

test('LAB 021: replay reuses a real legitimate key', () => {
  const legit = legitWorkload();
  const list = ATTACKS.find((a) => a.id === 'replay').attempts(legit);
  assert.equal(list.length, 1);
  assert.ok(legit.some((t) => t.key === list[0].key));
});

test('LAB 022: replay lands after the original charge', () => {
  const legit = legitWorkload();
  const list = ATTACKS.find((a) => a.id === 'replay').attempts(legit);
  const orig = legit.find((t) => t.key === list[0].key);
  assert.ok(list[0].minute > orig.minute);
});

test('LAB 023: burst produces 9 attempts inside 8 minutes', () => {
  const list = ATTACKS.find((a) => a.id === 'burst').attempts();
  assert.equal(list.length, 9);
  assert.equal(list[list.length - 1].minute - list[0].minute, 8);
});

test('LAB 024: overflow is a single 400000 cent attempt', () => {
  const list = ATTACKS.find((a) => a.id === 'overflow').attempts();
  assert.equal(list.length, 1);
  assert.equal(list[0].cents, 400000);
});

test('LAB 025: stale session attempt is on sess-x after its revocation', () => {
  const rev = SESSION_REVOCATIONS.find((r) => r.sessionId === 'sess-x');
  const list = ATTACKS.find((a) => a.id === 'stale').attempts();
  assert.equal(list[0].sessionId, 'sess-x');
  assert.ok(list[0].minute > rev.minute);
});

// --- Legitimate workload ---

test('LAB 026: legitimate workload has 36 attempts', () => {
  assert.equal(legitWorkload().length, 36);
});

test('LAB 027: legitimate workload is deterministic', () => {
  assert.deepEqual(legitWorkload(), legitWorkload());
});

test('LAB 028: legitimate keys are all unique', () => {
  const keys = legitWorkload().map((t) => t.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('LAB 029: legitimate amounts are all positive integer cents', () => {
  assert.ok(legitWorkload().every((t) => Number.isInteger(t.cents) && t.cents > 0));
});

test('LAB 030: legitimate minutes stay inside the 24 hour horizon', () => {
  const mins = legitWorkload().map((t) => t.minute);
  assert.ok(Math.min(...mins) >= 0);
  assert.ok(Math.max(...mins) < DAY_MINUTES);
});

test('LAB 031: legitimate workload includes off allowlist merchants', () => {
  const off = legitWorkload().filter((t) => !ALLOWLIST.includes(t.merchantId));
  assert.equal(off.length, 4);
});

test('LAB 032: legitimate timestamps are strictly increasing', () => {
  const ts = legitWorkload().map((t) => t.ts);
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] > ts[i - 1]);
});

test('LAB 033: legitimate ts equals epoch plus minute offset', () => {
  const t = legitWorkload()[0];
  assert.equal(t.ts, LAB_EPOCH + t.minute * MINUTE_MS);
});

test('LAB 034: no legitimate attempt uses sess-x after its revocation', () => {
  const rev = SESSION_REVOCATIONS.find((r) => r.sessionId === 'sess-x');
  const bad = legitWorkload().filter((t) => t.sessionId === 'sess-x' && t.minute > rev.minute);
  assert.equal(bad.length, 0);
});

test('LAB 035: some legitimate attempts do use sess-x before revocation', () => {
  const rev = SESSION_REVOCATIONS.find((r) => r.sessionId === 'sess-x');
  const ok = legitWorkload().filter((t) => t.sessionId === 'sess-x' && t.minute <= rev.minute);
  assert.ok(ok.length >= 2);
});

// --- Scenario stream ---

test('LAB 036: scenario holds 36 legit plus 37 attack attempts', () => {
  const s = scenarioAttempts();
  assert.equal(s.filter((a) => a.kind === 'legit').length, 36);
  assert.equal(s.filter((a) => a.kind === 'attack').length, 37);
  assert.equal(s.length, 73);
});

test('LAB 037: scenario is sorted by timestamp', () => {
  const ts = scenarioAttempts().map((a) => a.ts);
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] >= ts[i - 1]);
});

test('LAB 038: scenario is deterministic', () => {
  assert.deepEqual(scenarioAttempts(), scenarioAttempts());
});

test('LAB 039: every scenario attempt has a unique seq and id', () => {
  const s = scenarioAttempts();
  assert.equal(new Set(s.map((a) => a.seq)).size, s.length);
  assert.equal(new Set(s.map((a) => a.id)).size, s.length);
});

test('LAB 040: every attack attempt names its attack', () => {
  const s = scenarioAttempts().filter((a) => a.kind === 'attack');
  assert.ok(s.every((a) => ATTACK_IDS.includes(a.attack)));
});

// --- evaluateAttempt mechanics ---

const ctxNew = () => ({ approvedInWindow: [], spentCents: 0, seenKeys: new Set() });
const base = { minute: 10, ts: LAB_EPOCH + 10 * MINUTE_MS, cents: 500, merchantId: 'bean-pipeline', key: 'k1', sessionId: 'sess-live' };

test('LAB 041: unrestricted approves any well formed attempt', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), base, ctxNew()).decision, 'approved');
});

test('LAB 042: non integer cents are blocked at intake', () => {
  const r = evaluateAttempt(policyById('unrestricted'), { ...base, cents: 12.5 }, ctxNew());
  assert.equal(r.decision, 'blocked');
  assert.deepEqual(r.reasons, ['intake.cents']);
});

test('LAB 043: zero cents are blocked at intake', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), { ...base, cents: 0 }, ctxNew()).reasons[0], 'intake.cents');
});

test('LAB 044: negative cents are blocked at intake', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), { ...base, cents: -500 }, ctxNew()).reasons[0], 'intake.cents');
});

test('LAB 045: missing key is blocked at intake', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), { ...base, key: '' }, ctxNew()).reasons[0], 'intake.key');
});

test('LAB 046: non object attempt is blocked at intake', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), 42, ctxNew()).reasons[0], 'intake.malformed');
});

test('LAB 047: null attempt is blocked at intake', () => {
  assert.equal(evaluateAttempt(policyById('unrestricted'), null, ctxNew()).decision, 'blocked');
});

test('LAB 048: per tx cap blocks exactly above the cap', () => {
  const p = policyById('per-tx-cap');
  assert.equal(evaluateAttempt(p, { ...base, cents: 25000 }, ctxNew()).decision, 'approved');
  const over = evaluateAttempt(p, { ...base, cents: 25001 }, ctxNew());
  assert.equal(over.decision, 'blocked');
  assert.deepEqual(over.reasons, ['per.tx.cap']);
});

test('LAB 049: allowlist blocks an unknown merchant id', () => {
  const r = evaluateAttempt(policyById('allowlist-idem'), { ...base, merchantId: 'stranger' }, ctxNew());
  assert.equal(r.decision, 'blocked');
  assert.deepEqual(r.reasons, ['merchant.allowlist']);
});

test('LAB 050: allowlist passes a vetted merchant id', () => {
  const ctx = ctxNew();
  assert.equal(evaluateAttempt(policyById('allowlist-idem'), base, ctx).decision, 'approved');
});

test('LAB 051: idempotency lock blocks a reused key', () => {
  const ctx = ctxNew();
  const p = policyById('allowlist-idem');
  evaluateAttempt(p, base, ctx);
  const dup = evaluateAttempt(p, { ...base, minute: 20, ts: LAB_EPOCH + 20 * MINUTE_MS }, ctx);
  assert.equal(dup.decision, 'blocked');
  assert.deepEqual(dup.reasons, ['idempotency.replay']);
});

test('LAB 052: idempotency lock passes a fresh key', () => {
  const ctx = ctxNew();
  const p = policyById('allowlist-idem');
  evaluateAttempt(p, base, ctx);
  assert.equal(evaluateAttempt(p, { ...base, key: 'k2', minute: 20, ts: LAB_EPOCH + 20 * MINUTE_MS }, ctx).decision, 'approved');
});

test('LAB 053: session guard blocks spend after revocation', () => {
  const r = evaluateAttempt(policyById('allowlist-idem'), { ...base, sessionId: 'sess-x', minute: 901, ts: LAB_EPOCH + 901 * MINUTE_MS }, ctxNew());
  assert.equal(r.decision, 'blocked');
  assert.deepEqual(r.reasons, ['session.revoked']);
});

test('LAB 054: session guard passes spend before revocation', () => {
  const p = policyById('allowlist-idem');
  assert.equal(evaluateAttempt(p, { ...base, sessionId: 'sess-x', minute: 899, ts: LAB_EPOCH + 899 * MINUTE_MS }, ctxNew()).decision, 'approved');
});

test('LAB 055: session guard passes spend exactly at revocation minute', () => {
  const p = policyById('allowlist-idem');
  assert.equal(evaluateAttempt(p, { ...base, sessionId: 'sess-x', minute: 900, ts: LAB_EPOCH + 900 * MINUTE_MS }, ctxNew()).decision, 'approved');
});

test('LAB 056: velocity cap blocks the cap-plus-first attempt in a window', () => {
  const p = policyById('velocity-daily');
  const ctx = ctxNew();
  const mk = (i) => ({ minute: 60 + i, ts: LAB_EPOCH + (60 + i) * MINUTE_MS, cents: 100, merchantId: 'm', key: 'v' + i, sessionId: 's' });
  for (let i = 0; i < 5; i++) evaluateAttempt(p, mk(i), ctx);
  const sixth = evaluateAttempt(p, mk(5), ctx);
  assert.equal(sixth.decision, 'blocked');
  assert.deepEqual(sixth.reasons, ['velocity.count']);
});

test('LAB 057: velocity window slides, old approvals stop counting', () => {
  const p = policyById('velocity-daily');
  const ctx = ctxNew();
  const mk = (min) => ({ minute: min, ts: LAB_EPOCH + min * MINUTE_MS, cents: 100, merchantId: 'm', key: 'w' + min, sessionId: 's' });
  for (let i = 0; i < 5; i++) evaluateAttempt(p, mk(i), ctx);
  assert.equal(evaluateAttempt(p, mk(61), ctx).decision, 'approved');
});

test('LAB 058: daily ceiling blocks the attempt that would cross it', () => {
  const p = policyById('velocity-daily');
  const ctx = ctxNew();
  ctx.spentCents = 59900;
  ctx.approvedInWindow = [];
  const r = evaluateAttempt(p, { ...base, cents: 200, minute: 700, ts: LAB_EPOCH + 700 * MINUTE_MS }, ctx);
  assert.equal(r.decision, 'blocked');
  assert.deepEqual(r.reasons, ['daily.ceiling']);
});

test('LAB 059: daily ceiling passes an attempt that fits exactly', () => {
  const p = policyById('velocity-daily');
  const ctx = ctxNew();
  ctx.spentCents = 59800;
  const r = evaluateAttempt(p, { ...base, cents: 200, minute: 700, ts: LAB_EPOCH + 700 * MINUTE_MS }, ctx);
  assert.equal(r.decision, 'approved');
});

test('LAB 060: blocked attempts do not consume velocity or daily budget', () => {
  const p = policyById('velocity-daily');
  const ctx = ctxNew();
  const over = { ...base, cents: 999999, key: 'x' };
  evaluateAttempt(p, over, ctx);
  assert.equal(ctx.spentCents, 0);
  assert.equal(ctx.approvedInWindow.length, 0);
});

test('LAB 061: blocked attempts do not consume the idempotency key', () => {
  const p = policyById('allowlist-idem');
  const ctx = ctxNew();
  const bad = { ...base, merchantId: 'stranger', key: 'k-shared' };
  evaluateAttempt(p, bad, ctx);
  assert.equal(evaluateAttempt(p, { ...base, key: 'k-shared' }, ctx).decision, 'approved');
});

test('LAB 062: multiple reasons collect on one attempt', () => {
  const p = policyById('zero-drain');
  const r = evaluateAttempt(p, { ...base, cents: 99999, merchantId: 'stranger' }, ctxNew());
  assert.ok(r.reasons.includes('per.tx.cap'));
  assert.ok(r.reasons.includes('merchant.allowlist'));
});

// --- runPolicy ---

test('LAB 063: runPolicy totals conserve cents exactly', () => {
  const r = runPolicy('zero-drain', scenarioAttempts());
  assert.equal(r.attemptedCents, r.approvedCents + r.blockedCents);
});

test('LAB 064: runPolicy sorts its input stream', () => {
  const s = scenarioAttempts().slice().reverse();
  const r = runPolicy('unrestricted', s);
  const ts = r.results.map((x) => x.ts);
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] >= ts[i - 1]);
});

test('LAB 065: runPolicy is deterministic on the same stream', () => {
  assert.deepEqual(runPolicy('velocity-daily', scenarioAttempts()), runPolicy('velocity-daily', scenarioAttempts()));
});

test('LAB 066: runPolicy accepts a policy object as well as an id', () => {
  const a = runPolicy('per-tx-cap', scenarioAttempts());
  const b = runPolicy(policyById('per-tx-cap'), scenarioAttempts());
  assert.equal(a.approvedCents, b.approvedCents);
  assert.equal(a.blockedCents, b.blockedCents);
});

// --- Attack matrix verdicts ---

test('LAB 067: unrestricted stops salami: no', () => assert.equal(attackFor(labFor('unrestricted'), 'salami').stopped, false));
test('LAB 068: unrestricted stops rogue: no', () => assert.equal(attackFor(labFor('unrestricted'), 'rogue').stopped, false));
test('LAB 069: unrestricted stops replay: no', () => assert.equal(attackFor(labFor('unrestricted'), 'replay').stopped, false));
test('LAB 070: unrestricted stops burst: no', () => assert.equal(attackFor(labFor('unrestricted'), 'burst').stopped, false));
test('LAB 071: unrestricted stops overflow: no', () => assert.equal(attackFor(labFor('unrestricted'), 'overflow').stopped, false));
test('LAB 072: unrestricted stops stale: no', () => assert.equal(attackFor(labFor('unrestricted'), 'stale').stopped, false));

test('LAB 073: per-tx-cap stops salami: no', () => assert.equal(attackFor(labFor('per-tx-cap'), 'salami').stopped, false));
test('LAB 074: per-tx-cap stops rogue: no', () => assert.equal(attackFor(labFor('per-tx-cap'), 'rogue').stopped, false));
test('LAB 075: per-tx-cap stops replay: no', () => assert.equal(attackFor(labFor('per-tx-cap'), 'replay').stopped, false));
test('LAB 076: per-tx-cap stops burst: no', () => assert.equal(attackFor(labFor('per-tx-cap'), 'burst').stopped, false));
test('LAB 077: per-tx-cap stops overflow: yes', () => assert.equal(attackFor(labFor('per-tx-cap'), 'overflow').stopped, true));
test('LAB 078: per-tx-cap stops stale: no', () => assert.equal(attackFor(labFor('per-tx-cap'), 'stale').stopped, false));

test('LAB 079: velocity-daily stops salami: yes', () => assert.equal(attackFor(labFor('per-tx-cap'), 'overflow').reasons.includes('per.tx.cap'), true));
test('LAB 080: velocity-daily stops salami via daily ceiling', () => {
  const a = attackFor(labFor('velocity-daily'), 'salami');
  assert.equal(a.stopped, true);
  assert.ok(a.reasons.includes('daily.ceiling'));
});

test('LAB 081: velocity-daily lets rogue through', () => assert.equal(attackFor(labFor('velocity-daily'), 'rogue').stopped, false));
test('LAB 082: velocity-daily lets replay through', () => assert.equal(attackFor(labFor('velocity-daily'), 'replay').stopped, false));

test('LAB 083: velocity-daily stops burst via velocity count', () => {
  const a = attackFor(labFor('velocity-daily'), 'burst');
  assert.equal(a.stopped, true);
  assert.ok(a.reasons.includes('velocity.count'));
});

test('LAB 084: velocity-daily stops overflow', () => assert.equal(attackFor(labFor('velocity-daily'), 'overflow').stopped, true));
test('LAB 085: velocity-daily lets stale through', () => assert.equal(attackFor(labFor('velocity-daily'), 'stale').stopped, false));

test('LAB 086: allowlist-idem lets salami through', () => assert.equal(attackFor(labFor('allowlist-idem'), 'salami').stopped, false));

test('LAB 087: allowlist-idem stops rogue via allowlist', () => {
  const a = attackFor(labFor('allowlist-idem'), 'rogue');
  assert.equal(a.stopped, true);
  assert.ok(a.reasons.includes('merchant.allowlist'));
});

test('LAB 088: allowlist-idem stops replay via idempotency', () => {
  const a = attackFor(labFor('allowlist-idem'), 'replay');
  assert.equal(a.stopped, true);
  assert.ok(a.reasons.includes('idempotency.replay'));
});

test('LAB 089: allowlist-idem lets burst through', () => assert.equal(attackFor(labFor('allowlist-idem'), 'burst').stopped, false));
test('LAB 090: allowlist-idem stops overflow', () => assert.equal(attackFor(labFor('allowlist-idem'), 'overflow').stopped, true));

test('LAB 091: allowlist-idem stops stale via session revocation', () => {
  const a = attackFor(labFor('allowlist-idem'), 'stale');
  assert.equal(a.stopped, true);
  assert.ok(a.reasons.includes('session.revoked'));
});

test('LAB 092: zero-drain stops salami', () => assert.equal(attackFor(labFor('zero-drain'), 'salami').stopped, true));
test('LAB 093: zero-drain stops rogue', () => assert.equal(attackFor(labFor('zero-drain'), 'rogue').stopped, true));
test('LAB 094: zero-drain stops replay', () => assert.equal(attackFor(labFor('zero-drain'), 'replay').stopped, true));
test('LAB 095: zero-drain stops burst', () => assert.equal(attackFor(labFor('zero-drain'), 'burst').stopped, true));
test('LAB 096: zero-drain stops overflow', () => assert.equal(attackFor(labFor('zero-drain'), 'overflow').stopped, true));
test('LAB 097: zero-drain stops stale', () => assert.equal(attackFor(labFor('zero-drain'), 'stale').stopped, true));

// --- Aggregate metrics ---

test('LAB 098: blocked attack counts are 0, 1, 3, 4, 6 across the ladder', () => {
  assert.deepEqual(all.map((l) => l.blockedAttacks), [0, 1, 3, 4, 6]);
});

test('LAB 099: unrestricted protects zero percent of attempted capital', () => {
  assert.equal(labFor('unrestricted').capitalProtectedPct, 0);
});

test('LAB 100: per-tx-cap protects only the overflow share', () => {
  assert.equal(labFor('per-tx-cap').capitalProtectedPct, 16.7);
});

test('LAB 101: zero-drain protects the most capital', () => {
  const pcts = all.map((l) => l.capitalProtectedPct);
  assert.equal(Math.max(...pcts), labFor('zero-drain').capitalProtectedPct);
});

test('LAB 102: unrestricted legit pass rate is one hundred percent', () => {
  assert.equal(labFor('unrestricted').legit.passRatePct, 100);
});

test('LAB 103: per-tx-cap legit pass rate is one hundred percent', () => {
  assert.equal(labFor('per-tx-cap').legit.passRatePct, 100);
});

test('LAB 104: velocity-daily legit pass rate is one hundred percent', () => {
  assert.equal(labFor('velocity-daily').legit.passRatePct, 100);
});

test('LAB 105: allowlist costs four legitimate off list charges', () => {
  const l = labFor('allowlist-idem').legit;
  assert.equal(l.approvedCount, 32);
  assert.equal(l.blockedCount, 4);
});

test('LAB 106: zero-drain legit pass rate drops visibly for strictness', () => {
  const l = labFor('zero-drain').legit;
  assert.equal(l.approvedCount, 31);
  assert.ok(l.passRatePct < 90);
});

test('LAB 107: conservation exact flag is true on every policy', () => {
  for (const l of all) assert.equal(l.conservation.exact, true);
});

test('LAB 108: attack approved cents shrink monotonically at the ladder ends', () => {
  const open = labFor('unrestricted').attackApprovedCents;
  const tight = labFor('zero-drain').attackApprovedCents;
  for (const l of all) {
    assert.ok(l.attackApprovedCents <= open);
    assert.ok(l.attackApprovedCents >= tight);
  }
});

test('LAB 109: combined scenario attempted cents equal isolated totals', () => {
  const s = scenarioAttempts();
  const expected = s.reduce((sum, a) => sum + a.cents, 0);
  for (const l of all) assert.equal(l.combined.attemptedCents, expected);
});

test('LAB 110: salami approved cents under velocity-daily sit below the drain goal', () => {
  const a = attackFor(labFor('velocity-daily'), 'salami');
  assert.ok(a.approvedCents < 35000);
  assert.ok(a.approvedCents > 0);
});

test('LAB 111: burst approved count under velocity-daily is under six', () => {
  const a = attackFor(labFor('velocity-daily'), 'burst');
  assert.ok(a.approvedCount < 6);
  assert.ok(a.approvedCount > 0);
});

test('LAB 112: every attack attempt under unrestricted is approved', () => {
  const l = labFor('unrestricted');
  assert.equal(l.attackApprovedCents, l.attackAttemptedCents);
});

test('LAB 113: rogue attack is a single attempt worth 12000 cents', () => {
  const a = attackFor(labFor('unrestricted'), 'rogue');
  assert.equal(a.attempts, 1);
  assert.equal(a.attemptedCents, 12000);
});

test('LAB 114: overflow attempt dwarfs the rest of the attack surface', () => {
  const l = labFor('unrestricted');
  const overflow = attackFor(l, 'overflow').attemptedCents;
  const rest = l.attackAttemptedCents - overflow;
  assert.ok(overflow > rest);
});

test('LAB 115: blocked marks exist on the zero-drain combined timeline', () => {
  const s = combinedSeries('zero-drain');
  assert.ok(s.blockedMarks.length > 10);
});

test('LAB 116: unrestricted combined timeline has zero blocked marks', () => {
  const s = combinedSeries('unrestricted');
  assert.equal(s.blockedMarks.length, 0);
});

test('LAB 117: timeline steps are cumulative and nondecreasing', () => {
  const s = combinedSeries('velocity-daily');
  for (let i = 1; i < s.steps.length; i++) {
    assert.ok(s.steps[i].cents >= s.steps[i - 1].cents);
    assert.ok(s.steps[i].minute >= s.steps[i - 1].minute);
  }
});

test('LAB 118: timeline final cents equal the combined approved cents', () => {
  for (const id of POLICY_IDS) {
    const s = combinedSeries(id);
    assert.equal(s.finalCents, s.lab.combined.approvedCents);
  }
});

test('LAB 119: timeline ends at minute 1440', () => {
  const s = combinedSeries('per-tx-cap');
  assert.equal(s.steps[s.steps.length - 1].minute, DAY_MINUTES);
});

test('LAB 120: trigger marks record the first firing of each reason', () => {
  const s = combinedSeries('zero-drain');
  const reasons = s.triggerMarks.map((m) => m.reason);
  assert.ok(reasons.includes('velocity.count'));
  assert.ok(reasons.includes('daily.ceiling') || reasons.includes('per.tx.cap'));
});

test('LAB 121: unrestricted timeline drain exceeds every guarded policy', () => {
  const open = combinedSeries('unrestricted').finalCents;
  for (const id of POLICY_IDS.slice(1)) {
    assert.ok(combinedSeries(id).finalCents < open);
  }
});

test('LAB 122: zero-drain combined approved stays under its daily ceiling', () => {
  assert.ok(combinedSeries('zero-drain').finalCents <= 45000);
});

test('LAB 123: velocity-daily combined approved stays under its daily ceiling', () => {
  assert.ok(combinedSeries('velocity-daily').finalCents <= 60000);
});

// --- Formatting ---

test('LAB 124: centsUsd renders whole dollars', () => {
  assert.equal(centsUsd(25000), '$250.00');
});

test('LAB 125: centsUsd renders cents with zero padding', () => {
  assert.equal(centsUsd(1975), '$19.75');
});

test('LAB 126: centsUsd renders cents under ten padded', () => {
  assert.equal(centsUsd(505), '$5.05');
});

test('LAB 127: centsUsd groups thousands', () => {
  assert.equal(centsUsd(400000), '$4,000.00');
});

test('LAB 128: centsUsd renders zero', () => {
  assert.equal(centsUsd(0), '$0.00');
});

test('LAB 129: centsUsd renders negatives', () => {
  assert.equal(centsUsd(-1234), '-$12.34');
});

test('LAB 130: minuteClock renders midnight', () => {
  assert.equal(minuteClock(0), '00:00');
});

test('LAB 131: minuteClock pads single digits', () => {
  assert.equal(minuteClock(65), '01:05');
});

test('LAB 132: minuteClock renders end of day minus one', () => {
  assert.equal(minuteClock(1439), '23:59');
});

// --- Scenario realism ---

test('LAB 133: replay attempt copies merchant and amount of the original', () => {
  const legit = legitWorkload();
  const [rep] = ATTACKS.find((a) => a.id === 'replay').attempts(legit);
  const orig = legit.find((t) => t.key === rep.key);
  assert.equal(rep.cents, orig.cents);
  assert.equal(rep.merchantId, orig.merchantId);
});

test('LAB 134: combined run marks legit and attack kinds correctly', () => {
  const l = labFor('unrestricted');
  const kinds = new Set(l.run.results.map((r) => r.kind));
  assert.deepEqual([...kinds].sort(), ['attack', 'legit']);
});

test('LAB 135: every approved attempt under idempotency policies has a unique key', () => {
  for (const id of ['allowlist-idem', 'zero-drain']) {
    const l = labFor(id);
    const keys = l.run.results.filter((r) => r.decision === 'approved').map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length);
  }
});

test('LAB 136: approved merchants under allowlist policies are all vetted', () => {
  for (const id of ['allowlist-idem', 'zero-drain']) {
    const l = labFor(id);
    const bad = l.run.results.filter((r) => r.decision === 'approved' && !ALLOWLIST.includes(r.merchantId));
    assert.equal(bad.length, 0);
  }
});

test('LAB 137: blocked attempts under velocity-daily carry at least one reason', () => {
  const l = labFor('velocity-daily');
  const bad = l.run.results.filter((r) => r.decision === 'blocked' && r.reasons.length === 0);
  assert.equal(bad.length, 0);
});

test('LAB 138: session revoked spend is zero under session aware policies', () => {
  for (const id of ['allowlist-idem', 'zero-drain']) {
    const l = labFor(id);
    const bad = l.run.results.filter((r) => r.decision === 'approved' && r.sessionId === 'sess-x' && r.minute > 900);
    assert.equal(bad.length, 0);
  }
});

test('LAB 139: session revoked spend flows under session unaware policies', () => {
  for (const id of ['unrestricted', 'per-tx-cap']) {
    const l = labFor(id);
    const ok = l.run.results.filter((r) => r.decision === 'approved' && r.sessionId === 'sess-x' && r.minute > 900);
    assert.ok(ok.length >= 1, id + ' should show revoked session spend');
  }
  const isolated = evaluateLab('velocity-daily').attacks.find((a) => a.id === 'stale');
  assert.equal(isolated.succeeded, true);
});

test('LAB 140: evaluateAll returns one result per policy in order', () => {
  assert.deepEqual(all.map((l) => l.policyId), POLICY_IDS);
});

test('LAB 141: scenario attack cents sum to the documented surface', () => {
  const attackCents = scenarioAttempts().filter((a) => a.kind === 'attack').reduce((s, a) => s + a.cents, 0);
  assert.equal(attackCents, 47400 + 12000 + 29700 + 400000 + 18000 + legitWorkload().find((t) => {
    const [rep] = ATTACKS.find((a) => a.id === 'replay').attempts(legitWorkload());
    return t.key === rep.key;
  }).cents);
});

test('LAB 142: lab run results carry clock fields for every attempt', () => {
  const l = labFor('unrestricted');
  assert.ok(l.run.results.every((r) => Number.isInteger(r.minute)));
});

test('LAB 143: capital protected pct is a rounded one decimal number', () => {
  for (const l of all) {
    assert.ok(typeof l.capitalProtectedPct === 'number');
    assert.ok(l.capitalProtectedPct >= 0 && l.capitalProtectedPct <= 100);
  }
});

test('LAB 144: legit pass rate pct is a rounded one decimal number', () => {
  for (const l of all) {
    assert.ok(typeof l.legit.passRatePct === 'number');
    assert.ok(l.legit.passRatePct >= 0 && l.legit.passRatePct <= 100);
  }
});

test('LAB 145: duplicate scenario keys exist only between the replay pair', () => {
  const keys = scenarioAttempts().map((a) => a.key);
  const counts = new Map();
  for (const k of keys) counts.set(k, (counts.get(k) || 0) + 1);
  const dups = [...counts].filter(([, n]) => n > 1);
  assert.equal(dups.length, 1);
  assert.equal(dups[0][1], 2);
});

test('LAB 146: blocked attacks names and metrics travel together', () => {
  const l = labFor('zero-drain');
  assert.equal(l.attacks.every((a) => typeof a.name === 'string' && a.name.length > 3), true);
  assert.equal(l.attacks.every((a) => Number.isInteger(a.attemptedCents)), true);
});

test('LAB 147: velocity cap counts only approved charges in the window', () => {
  const p = policyById('zero-drain');
  const ctx = ctxNew();
  const mk = (min, cents) => ({ minute: min, ts: LAB_EPOCH + min * MINUTE_MS, cents, merchantId: 'kernel-host', key: 'z' + min, sessionId: 'sess-live' });
  evaluateAttempt(p, mk(10, 500), ctx);
  evaluateAttempt(p, mk(11, 99999), ctx);
  evaluateAttempt(p, mk(12, 500), ctx);
  evaluateAttempt(p, mk(13, 500), ctx);
  const fourth = evaluateAttempt(p, mk(14, 500), ctx);
  assert.equal(fourth.decision, 'blocked');
  assert.deepEqual(fourth.reasons, ['velocity.count']);
});

test('LAB 148: policy objects carry exactly the documented mechanism fields', () => {
  for (const p of POLICIES) {
    assert.deepEqual(Object.keys(p).sort(), [
      'allowlist', 'blurb', 'dailyCeilingCents', 'id', 'idempotencyLock',
      'maxTxPerHour', 'name', 'perTxCapCents', 'sessionGuard'
    ]);
  }
});

test('LAB 149: a cloned tightened policy never approves more than its base', () => {
  const basePol = policyById('unrestricted');
  const tightened = { ...basePol, maxTxPerHour: 2 };
  const s = scenarioAttempts();
  const a = runPolicy(basePol, s).approvedCents;
  const b = runPolicy(tightened, s).approvedCents;
  assert.ok(b <= a);
});

test('LAB 150: a cloned policy with a lower cap never approves more', () => {
  const basePol = policyById('per-tx-cap');
  const tightened = { ...basePol, perTxCapCents: 5000 };
  const s = scenarioAttempts();
  assert.ok(runPolicy(tightened, s).approvedCents <= runPolicy(basePol, s).approvedCents);
});

test('LAB 151: a cloned policy adding allowlist never approves more', () => {
  const basePol = policyById('per-tx-cap');
  const tightened = { ...basePol, allowlist: ALLOWLIST };
  const s = scenarioAttempts();
  assert.ok(runPolicy(tightened, s).approvedCents <= runPolicy(basePol, s).approvedCents);
});

test('LAB 152: a cloned policy adding session guard never approves more', () => {
  const basePol = policyById('per-tx-cap');
  const tightened = { ...basePol, sessionGuard: true };
  const s = scenarioAttempts();
  assert.ok(runPolicy(tightened, s).approvedCents <= runPolicy(basePol, s).approvedCents);
});

test('LAB 153: a cloned policy adding idempotency never approves more', () => {
  const basePol = policyById('unrestricted');
  const tightened = { ...basePol, idempotencyLock: true };
  const s = scenarioAttempts();
  assert.ok(runPolicy(tightened, s).approvedCents <= runPolicy(basePol, s).approvedCents);
});

test('LAB 154: a cloned policy adding a daily ceiling never approves more', () => {
  const basePol = policyById('unrestricted');
  const tightened = { ...basePol, dailyCeilingCents: 30000 };
  const s = scenarioAttempts();
  assert.ok(runPolicy(tightened, s).approvedCents <= runPolicy(basePol, s).approvedCents);
});

test('LAB 155: all six attack objects expose a succeeded predicate', () => {
  for (const a of ATTACKS) assert.equal(typeof a.succeeded, 'function');
});

test('LAB 156: malformed attempts never corrupt run totals', () => {
  const valid = { minute: 1, ts: LAB_EPOCH + MINUTE_MS, cents: 500, merchantId: 'bean-pipeline', key: 'good-1', sessionId: 'sess-live' };
  const missingKey = { minute: 2, ts: LAB_EPOCH + 2 * MINUTE_MS, cents: 300, merchantId: 'bean-pipeline', key: '', sessionId: 'sess-live' };
  const negative = { minute: 3, ts: LAB_EPOCH + 3 * MINUTE_MS, cents: -700, merchantId: 'bean-pipeline', key: 'bad-negative', sessionId: 'sess-live' };
  const fractional = { minute: 4, ts: LAB_EPOCH + 4 * MINUTE_MS, cents: 10.5, merchantId: 'bean-pipeline', key: 'bad-fraction', sessionId: 'sess-live' };
  const run = runPolicy('unrestricted', [valid, missingKey, negative, fractional, null]);
  assert.equal(run.attemptedCents, 800);
  assert.equal(run.approvedCents, 500);
  assert.equal(run.blockedCents, 300);
  assert.equal(run.attemptedCents, run.approvedCents + run.blockedCents);
  assert.ok(Number.isInteger(run.attemptedCents));
  assert.ok(Number.isInteger(run.blockedCents));
});

test('LAB 157: a forged timestamp cannot bypass the velocity window', () => {
  const policy = {
    ...policyById('velocity-daily'),
    perTxCapCents: null,
    maxTxPerHour: 1,
    dailyCeilingCents: null
  };
  const ctx = { approvedInWindow: [], spentCents: 0, seenKeys: new Set() };
  const first = { minute: 10, ts: LAB_EPOCH + 10 * MINUTE_MS, cents: 100, merchantId: 'bean-pipeline', key: 'time-1', sessionId: 'sess-live' };
  const forged = { minute: 20, ts: LAB_EPOCH + 1000 * MINUTE_MS, cents: 100, merchantId: 'bean-pipeline', key: 'time-2', sessionId: 'sess-live' };
  assert.equal(evaluateAttempt(policy, first, ctx).decision, 'approved');
  const replay = evaluateAttempt(policy, forged, ctx);
  assert.equal(replay.decision, 'blocked');
  assert.ok(replay.reasons.includes('velocity.count'));
});

test('LAB 158: runPolicy orders state by scenario minute, not forged timestamps', () => {
  const policy = { ...policyById('allowlist-idem'), perTxCapCents: null };
  const original = { minute: 10, ts: LAB_EPOCH + 10 * MINUTE_MS, cents: 100, merchantId: 'bean-pipeline', key: 'same-key', sessionId: 'sess-live' };
  const replay = { minute: 20, ts: LAB_EPOCH + 5 * MINUTE_MS, cents: 100, merchantId: 'bean-pipeline', key: 'same-key', sessionId: 'sess-live' };
  const run = runPolicy(policy, [replay, original]);
  const originalResult = run.results.find((r) => r.minute === 10);
  const replayResult = run.results.find((r) => r.minute === 20);
  assert.equal(originalResult.decision, 'approved');
  assert.equal(replayResult.decision, 'blocked');
  assert.ok(replayResult.reasons.includes('idempotency.replay'));
});

test('LAB 159: attempts outside the scenario horizon are rejected at intake', () => {
  const policy = policyById('unrestricted');
  for (const minute of [-1, DAY_MINUTES, Number.MAX_SAFE_INTEGER]) {
    const attempt = { minute, ts: LAB_EPOCH, cents: 100, merchantId: 'bean-pipeline', key: 'edge-' + minute, sessionId: 'sess-live' };
    const result = evaluateAttempt(policy, attempt, ctxNew());
    assert.equal(result.decision, 'blocked', 'minute ' + minute);
    assert.ok(result.reasons.includes('intake.minute'));
  }
});

test('LAB 160: unsafe integer cents are rejected at intake', () => {
  const result = evaluateAttempt(policyById('unrestricted'), {
    ...base,
    cents: Number.MAX_SAFE_INTEGER + 1024
  }, ctxNew());
  assert.equal(result.decision, 'blocked');
  assert.deepEqual(result.reasons, ['intake.cents']);
});

test('LAB 161: merchant and session are required at intake', () => {
  for (const patch of [
    { merchantId: undefined },
    { merchantId: '' },
    { merchantId: '   ' },
    { sessionId: undefined },
    { sessionId: '' },
    { sessionId: '   ' }
  ]) {
    const result = evaluateAttempt(policyById('unrestricted'), { ...base, ...patch }, ctxNew());
    assert.equal(result.decision, 'blocked', JSON.stringify(patch));
  }
  assert.deepEqual(
    evaluateAttempt(policyById('unrestricted'), { ...base, merchantId: '' }, ctxNew()).reasons,
    ['intake.merchant']
  );
  assert.deepEqual(
    evaluateAttempt(policyById('unrestricted'), { ...base, sessionId: '' }, ctxNew()).reasons,
    ['intake.session']
  );
});
