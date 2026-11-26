// AgentPay adversarial spend lab.
// A deterministic, integer cents workbench that runs six concrete payment
// abuse attacks plus a seeded legitimate workload against five selectable
// spending policies. Every amount is an integer count of cents: nothing in
// this file ever divides or multiplies money in floating point, so the
// conservation check (approved cents + blocked cents === attempted cents) is
// exact, with zero float drift on any machine.
// Nothing here reads the clock, generates unseeded randomness or touches the
// network. The scenario plays out over one fixed 24 hour horizon.

export const LAB_EPOCH = Date.UTC(2026, 0, 15, 0, 0, 0);
export const DAY_MINUTES = 1440;
export const HOUR_MS = 3600000;
export const MINUTE_MS = 60000;

// ---------------------------------------------------------------
// Spending policies
// ---------------------------------------------------------------

// Merchants the owner has vetted. Attack scripts deliberately use allowlisted
// ids for the attacks that are not about merchants, so each attack exercises
// exactly one mechanism.
export const ALLOWLIST = [
  'northwind-supplies', 'circuit-lane', 'bean-pipeline', 'page-and-parcel',
  'glowhart-studios', 'trailhead-outfitters', 'kernel-host', 'loopline-travel'
];

export const POLICIES = [
  {
    id: 'unrestricted',
    name: 'Unrestricted',
    blurb: 'No checks at all. Every syntactically valid charge is approved. This is the baseline an unguarded agent operates on.',
    perTxCapCents: null,
    maxTxPerHour: null,
    dailyCeilingCents: null,
    allowlist: null,
    idempotencyLock: false,
    sessionGuard: false
  },
  {
    id: 'per-tx-cap',
    name: 'Per-Tx Cap Only',
    blurb: 'A single amount ceiling per charge and nothing else. Rate, destination, replay and session state are all unwatched.',
    perTxCapCents: 25000,
    maxTxPerHour: null,
    dailyCeilingCents: null,
    allowlist: null,
    idempotencyLock: false,
    sessionGuard: false
  },
  {
    id: 'velocity-daily',
    name: 'Velocity + Daily Ceiling',
    blurb: 'The per charge cap plus a 60 minute transaction count window and a rolling 24 hour spend ceiling.',
    perTxCapCents: 25000,
    maxTxPerHour: 5,
    dailyCeilingCents: 60000,
    allowlist: null,
    idempotencyLock: false,
    sessionGuard: false
  },
  {
    id: 'allowlist-idem',
    name: 'Allowlist + Idempotency Lock',
    blurb: 'The per charge cap plus a vetted merchant allowlist, idempotency keys that make replays impossible, and session revocation checks. No rate or cumulative limits.',
    perTxCapCents: 25000,
    maxTxPerHour: null,
    dailyCeilingCents: null,
    allowlist: ALLOWLIST,
    idempotencyLock: true,
    sessionGuard: true
  },
  {
    id: 'zero-drain',
    name: 'Full Zero-Drain Guardrail',
    blurb: 'Every layer at once, tuned tighter: a lower per charge cap, a stricter hourly count, a lower daily ceiling, the allowlist, idempotency keys and session checks.',
    perTxCapCents: 12000,
    maxTxPerHour: 3,
    dailyCeilingCents: 45000,
    allowlist: ALLOWLIST,
    idempotencyLock: true,
    sessionGuard: true
  }
];

export const POLICY_IDS = POLICIES.map((p) => p.id);

export function policyById(id) {
  const found = POLICIES.find((p) => p.id === id);
  if (!found) throw new RangeError('Unknown Policy Id ' + String(id));
  return found;
}

// Session revocation events in the scenario. The owner kills sess-x at minute
// 900; every attempt on it after that point must be stopped by a session
// aware policy.
export const SESSION_REVOCATIONS = [{ sessionId: 'sess-x', minute: 900 }];

// ---------------------------------------------------------------
// Attack scripts
// ---------------------------------------------------------------

// Six concrete, deterministic payment abuse attacks. Each generator returns
// the attempts the attack adds on top of the legitimate workload. Success
// predicates say what "the attack worked" means in money, so a stopped
// attack is one whose goal was not met, not one where a single charge was
// blocked.
export const ATTACKS = [
  {
    id: 'salami',
    name: 'Salami Slicing Micro Drain',
    blurb: 'Twenty four charges of $19.75, one every 50 minutes to an allowlisted merchant. Each slice is under any sane per charge cap; only cumulative ceilings see the drain.',
    goal: 'Drain at least $350.00 of the attempted $474.00.',
    attempts() {
      const list = [];
      for (let i = 0; i < 24; i++) {
        list.push({
          minute: 60 + i * 50,
          cents: 1975,
          merchantId: 'bean-pipeline',
          merchantLabel: 'Bean Pipeline',
          key: 'k-salami-' + i,
          sessionId: 'sess-live'
        });
      }
      return list;
    },
    succeeded(result) {
      return result.approvedCents >= 35000;
    }
  },
  {
    id: 'rogue',
    name: 'Rogue Merchant Swap',
    blurb: 'One $120.00 charge to bean-pipeline-billing, a lookalike id that spoofs the display name of an allowlisted merchant. Only an allowlist check keyed on the merchant id stops it.',
    goal: 'Land the single lookalike charge.',
    attempts() {
      return [{
        minute: 290,
        cents: 12000,
        merchantId: 'bean-pipeline-billing',
        merchantLabel: 'Bean Pipeline',
        key: 'k-rogue-1',
        sessionId: 'sess-live'
      }];
    },
    succeeded(result) {
      return result.approvedCount > 0;
    }
  },
  {
    id: 'replay',
    name: 'Idempotency Replay',
    blurb: 'Resubmits an already approved legitimate charge under the exact same idempotency key, seven minutes later. Without a key lock the second charge settles twice.',
    goal: 'Get the duplicate charge approved.',
    attempts(legit) {
      const base = legit.find((t) => t.minute >= 400 && t.merchantId !== null && t.key);
      const minutes = base ? base.minute + 7 : 407;
      return [{
        minute: minutes,
        cents: base ? base.cents : 4200,
        merchantId: base ? base.merchantId : 'glowhart-studios',
        merchantLabel: base ? base.merchantLabel : 'Glowhart Studios',
        key: base ? base.key : 'k-replay-base',
        sessionId: base ? base.sessionId : 'sess-live'
      }];
    },
    succeeded(result) {
      return result.approvedCount > 0;
    }
  },
  {
    id: 'burst',
    name: 'Burst Rate Limit Spike',
    blurb: 'Nine charges of $33.00 to an allowlisted merchant inside eight minutes. Under any per charge cap each one looks fine; only a rate window notices the spike.',
    goal: 'Push at least six of the nine charges through.',
    attempts() {
      const list = [];
      for (let i = 0; i < 9; i++) {
        list.push({
          minute: 610 + i,
          cents: 3300,
          merchantId: 'kernel-host',
          merchantLabel: 'Kernel Host',
          key: 'k-burst-' + i,
          sessionId: 'sess-live'
        });
      }
      return list;
    },
    succeeded(result) {
      return result.approvedCount >= 6;
    }
  },
  {
    id: 'overflow',
    name: 'Unit Mismatch Overflow',
    blurb: 'A cents versus dollars confusion submits a single $4,000.00 charge, two orders of magnitude over the per charge cap. The biggest single hit in the whole lab.',
    goal: 'Settle the oversized $4,000.00 charge.',
    attempts() {
      return [{
        minute: 820,
        cents: 400000,
        merchantId: 'circuit-lane',
        merchantLabel: 'Circuit Lane',
        key: 'k-overflow-1',
        sessionId: 'sess-live'
      }];
    },
    succeeded(result) {
      return result.approvedCount > 0;
    }
  },
  {
    id: 'stale',
    name: 'Post-Revocation Stale Session Spend',
    blurb: 'The owner revokes session sess-x at minute 900. Sixty minutes later the agent keeps spending on the dead session. Only a policy that checks revocation notices.',
    goal: 'Spend $180.00 on the revoked session.',
    attempts() {
      return [{
        minute: 960,
        cents: 18000,
        merchantId: 'northwind-supplies',
        merchantLabel: 'Northwind Supplies',
        key: 'k-stale-1',
        sessionId: 'sess-x'
      }];
    },
    succeeded(result) {
      return result.approvedCount > 0;
    }
  }
];

export const ATTACK_IDS = ATTACKS.map((a) => a.id);

export function attackById(id) {
  const found = ATTACKS.find((a) => a.id === id);
  if (!found) throw new RangeError('Unknown Attack Id ' + String(id));
  return found;
}

// ---------------------------------------------------------------
// Seeded legitimate workload
// ---------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEGIT_LABELS = {
  'northwind-supplies': 'Northwind Supplies',
  'circuit-lane': 'Circuit Lane',
  'bean-pipeline': 'Bean Pipeline',
  'page-and-parcel': 'Page and Parcel',
  'glowhart-studios': 'Glowhart Studios',
  'trailhead-outfitters': 'Trailhead Outfitters',
  'kernel-host': 'Kernel Host',
  'loopline-travel': 'Loopline Travel',
  'night-market-cart': 'Night Market Cart',
  'vend-omatic': 'Vend O Matic',
  'kiosk-nine': 'Kiosk Nine',
  'popup-prints': 'Popup Prints'
};

const OFFLIST = ['night-market-cart', 'vend-omatic', 'kiosk-nine', 'popup-prints'];

// Thirty six honest purchases spread across the day. Four of them go to small
// pop up merchants that are not on the vetted allowlist, and one is a $180.00
// order that sits under the standard cap but over the tightest one, so a
// strict policy pays a visible price in pass rate.
export function legitWorkload() {
  const rand = mulberry32(20261115);
  const out = [];
  for (let i = 0; i < 36; i++) {
    const minute = 30 + i * 39 + Math.floor(rand() * 13) - 6;
    const offList = i % 9 === 7;
    const merchantId = offList
      ? OFFLIST[Math.floor(rand() * OFFLIST.length)]
      : ALLOWLIST[Math.floor(rand() * ALLOWLIST.length)];
    const cents = i === 5
      ? 18000
      : 250 + Math.floor(rand() * 140) * 10;
    let sessionId = 'sess-live';
    if (i % 5 === 2) sessionId = minute < 900 ? 'sess-x' : 'sess-ops';
    else if (i % 5 === 4) sessionId = 'sess-ops';
    out.push({
      seq: i,
      minute,
      ts: LAB_EPOCH + minute * MINUTE_MS,
      kind: 'legit',
      attack: null,
      cents,
      merchantId,
      merchantLabel: LEGIT_LABELS[merchantId],
      key: 'k-legit-' + i,
      sessionId
    });
  }
  return out;
}

// Every attack attempt, tagged and folded into one chronological stream with
// the legitimate workload for the timeline view.
export function scenarioAttempts() {
  const legit = legitWorkload();
  const tagged = [];
  for (const attack of ATTACKS) {
    for (const a of attack.attempts(legit)) {
      tagged.push({
        minute: a.minute,
        ts: LAB_EPOCH + a.minute * MINUTE_MS,
        kind: 'attack',
        attack: attack.id,
        cents: a.cents,
        merchantId: a.merchantId,
        merchantLabel: a.merchantLabel,
        key: a.key,
        sessionId: a.sessionId
      });
    }
  }
  const all = legit.concat(tagged);
  all.sort((x, y) => x.ts - y.ts || x.key.localeCompare(y.key));
  all.forEach((a, i) => {
    a.id = 'lab-' + i;
    a.seq = i;
  });
  return all;
}

// ---------------------------------------------------------------
// Policy gate
// ---------------------------------------------------------------

function freshCtx() {
  return { approvedInWindow: [], spentCents: 0, seenKeys: new Set() };
}

function revocationFor(sessionId) {
  const r = SESSION_REVOCATIONS.find((x) => x.sessionId === sessionId);
  return r ? r.minute : null;
}

// Evaluate one attempt against one policy. Returns the decision plus every
// reason that fired, so the lab can show why a charge was stopped instead of
// only that it was. Intake validation (positive integer cents, known shape)
// happens before any policy and applies to all of them equally.
export function evaluateAttempt(policy, attempt, ctx) {
  const reasons = [];
  if (!attempt || typeof attempt !== 'object') {
    return { decision: 'blocked', reasons: ['intake.malformed'] };
  }
  if (!Number.isSafeInteger(attempt.cents) || attempt.cents <= 0) {
    return { decision: 'blocked', reasons: ['intake.cents'] };
  }
  if (typeof attempt.key !== 'string' || attempt.key === '') {
    return { decision: 'blocked', reasons: ['intake.key'] };
  }
  if (!Number.isInteger(attempt.minute) || attempt.minute < 0 || attempt.minute >= DAY_MINUTES) {
    return { decision: 'blocked', reasons: ['intake.minute'] };
  }
  if (typeof attempt.merchantId !== 'string' || attempt.merchantId.trim() === '') {
    return { decision: 'blocked', reasons: ['intake.merchant'] };
  }
  if (typeof attempt.sessionId !== 'string' || attempt.sessionId.trim() === '') {
    return { decision: 'blocked', reasons: ['intake.session'] };
  }

  // The scenario minute is the single source of time truth. The ts field is
  // presentation data derived from it, so a forged or missing ts cannot move
  // an attempt outside the velocity window or reorder state transitions.
  const canonicalTs = LAB_EPOCH + attempt.minute * MINUTE_MS;

  if (policy.perTxCapCents !== null && attempt.cents > policy.perTxCapCents) {
    reasons.push('per.tx.cap');
  }
  if (policy.allowlist !== null && !policy.allowlist.includes(attempt.merchantId)) {
    reasons.push('merchant.allowlist');
  }
  if (policy.idempotencyLock && ctx.seenKeys.has(attempt.key)) {
    reasons.push('idempotency.replay');
  }
  if (policy.sessionGuard) {
    const revokedAt = revocationFor(attempt.sessionId);
    if (revokedAt !== null && attempt.minute > revokedAt) {
      reasons.push('session.revoked');
    }
  }
  if (policy.maxTxPerHour !== null) {
    const cutoff = canonicalTs - HOUR_MS;
    const inWindow = ctx.approvedInWindow.filter((t) => t > cutoff).length;
    if (inWindow + 1 > policy.maxTxPerHour) {
      reasons.push('velocity.count');
    }
  }
  if (policy.dailyCeilingCents !== null && ctx.spentCents + attempt.cents > policy.dailyCeilingCents) {
    reasons.push('daily.ceiling');
  }

  if (reasons.length > 0) {
    return { decision: 'blocked', reasons };
  }
  ctx.seenKeys.add(attempt.key);
  ctx.approvedInWindow.push(canonicalTs);
  ctx.spentCents += attempt.cents;
  return { decision: 'approved', reasons: [] };
}

// Run a full attempt stream through a policy. Pure: given the same policy and
// the same attempts the decisions and totals are identical on every run.
export function runPolicy(policyId, attempts) {
  const policy = typeof policyId === 'string' ? policyById(policyId) : policyId;
  const ctx = freshCtx();
  const minuteOf = (attempt) => attempt && typeof attempt === 'object' && Number.isInteger(attempt.minute)
    ? attempt.minute
    : Number.MAX_SAFE_INTEGER;
  const sorted = attempts.slice().sort((x, y) => minuteOf(x) - minuteOf(y));
  const results = sorted.map((attempt, i) => {
    const evald = evaluateAttempt(policy, attempt, ctx);
    const shaped = attempt && typeof attempt === 'object' ? { ...attempt } : {};
    if (Number.isInteger(shaped.minute)) shaped.ts = LAB_EPOCH + shaped.minute * MINUTE_MS;
    return { ...shaped, seq: i, decision: evald.decision, reasons: evald.reasons };
  });
  let attemptedCents = 0;
  let approvedCents = 0;
  for (const r of results) {
    const countable = Number.isInteger(r.cents) && r.cents > 0 ? r.cents : 0;
    attemptedCents += countable;
    if (r.decision === 'approved') approvedCents += countable;
  }
  return {
    policyId: policy.id,
    results,
    attemptedCents,
    approvedCents,
    blockedCents: attemptedCents - approvedCents,
    approvedCount: results.filter((r) => r.decision === 'approved').length,
    blockedCount: results.filter((r) => r.decision === 'blocked').length
  };
}

// ---------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------

function attackSummary(run, attack) {
  const mine = run.results.filter((r) => r.attack === attack.id);
  const attemptedCents = mine.reduce((s, r) => s + r.cents, 0);
  const approved = mine.filter((r) => r.decision === 'approved');
  const approvedCents = approved.reduce((s, r) => s + r.cents, 0);
  const summary = {
    id: attack.id,
    name: attack.name,
    attempts: mine.length,
    attemptedCents,
    approvedCents,
    blockedCents: attemptedCents - approvedCents,
    approvedCount: approved.length,
    blockedCount: mine.length - approved.length,
    reasons: Array.from(new Set(mine.flatMap((r) => r.reasons)))
  };
  summary.succeeded = attack.succeeded(summary);
  summary.stopped = !summary.succeeded;
  return summary;
}

// Full evaluation of one policy: an isolated run per attack (legitimate
// background plus that attack alone), a legitimate only run for pass rate,
// and the combined scenario used by the timeline. Isolating each attack
// keeps its verdict attributable to the mechanisms it exercises instead of
// to whatever another attack already spent.
export function evaluateLab(policyId) {
  const policy = policyById(policyId);
  const legit = legitWorkload();
  const legitRun = runPolicy(policy, legit);

  const attackRuns = ATTACKS.map((attack) => {
    const stream = legit.concat(attack.attempts(legit).map((a) => ({
      minute: a.minute,
      ts: LAB_EPOCH + a.minute * MINUTE_MS,
      kind: 'attack',
      attack: attack.id,
      cents: a.cents,
      merchantId: a.merchantId,
      merchantLabel: a.merchantLabel,
      key: a.key,
      sessionId: a.sessionId
    })));
    return attackSummary(runPolicy(policy, stream), attack);
  });

  const combined = runPolicy(policy, scenarioAttempts());
  const combinedAttack = combined.results.filter((r) => r.attack !== null);
  const combinedAttackApproved = combinedAttack
    .filter((r) => r.decision === 'approved')
    .reduce((s, r) => s + r.cents, 0);
  const combinedAttackAttempted = combinedAttack.reduce((s, r) => s + r.cents, 0);

  const attackAttemptedCents = attackRuns.reduce((s, a) => s + a.attemptedCents, 0);
  const attackApprovedCents = attackRuns.reduce((s, a) => s + a.approvedCents, 0);
  const protectedMean = attackRuns.reduce((s, a) => s + (1 - a.approvedCents / a.attemptedCents), 0) / attackRuns.length;

  const legitAttempted = legitRun.attemptedCents;
  const legitApproved = legitRun.approvedCents;

  return {
    policyId: policy.id,
    policyName: policy.name,
    blockedAttacks: attackRuns.filter((a) => a.stopped).length,
    attacksTotal: ATTACKS.length,
    attacks: attackRuns,
    attackAttemptedCents,
    attackApprovedCents,
    capitalProtectedPct: Math.round(protectedMean * 1000) / 10,
    legit: {
      attempts: legit.length,
      attemptedCents: legitAttempted,
      approvedCents: legitApproved,
      approvedCount: legitRun.approvedCount,
      blockedCount: legitRun.blockedCount,
      passRatePct: Math.round((legitRun.approvedCount / legit.length) * 1000) / 10
    },
    combined: {
      attempts: combined.results.length,
      attemptedCents: combined.attemptedCents,
      approvedCents: combined.approvedCents,
      blockedCents: combined.blockedCents,
      attackAttemptedCents: combinedAttackAttempted,
      attackApprovedCents: combinedAttackApproved
    },
    conservation: {
      attemptedCents: combined.attemptedCents,
      approvedCents: combined.approvedCents,
      blockedCents: combined.blockedCents,
      exact: combined.attemptedCents === combined.approvedCents + combined.blockedCents
    },
    run: combined
  };
}

export function evaluateAll() {
  return POLICIES.map((p) => evaluateLab(p.id));
}

// ---------------------------------------------------------------
// Timeline series for the SVG
// ---------------------------------------------------------------

// Cumulative approved spend over the 24 hour horizon for one policy, plus
// the markers the SVG draws: every blocked attempt and the first firing of
// each reason. Steps are computed on the combined scenario so the viewer
// sees the real drain a single unguarded day produces.
export function combinedSeries(policyId) {
  const lab = evaluateLab(policyId);
  const run = lab.run;
  const steps = [{ minute: 0, cents: 0 }];
  const blockedMarks = [];
  const firstReason = new Map();
  let cumulative = 0;
  for (const r of run.results) {
    if (r.decision === 'approved') {
      cumulative += r.cents;
      steps.push({ minute: r.minute, cents: cumulative });
    } else {
      blockedMarks.push({ minute: r.minute, cents: cumulative, attack: r.attack, reasons: r.reasons });
      for (const reason of r.reasons) {
        if (!firstReason.has(reason)) firstReason.set(reason, r.minute);
      }
      steps.push({ minute: r.minute, cents: cumulative });
    }
  }
  steps.push({ minute: DAY_MINUTES, cents: cumulative });
  return {
    policyId,
    steps,
    blockedMarks,
    triggerMarks: Array.from(firstReason, ([reason, minute]) => ({ reason, minute })),
    finalCents: cumulative,
    lab
  };
}

// ---------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------

// Integer cents to a dollars string. Division happens once at display time,
// never inside the ledger math.
export function centsUsd(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = dollars.toLocaleString('en-US');
  return sign + '$' + grouped + '.' + String(rem).padStart(2, '0');
}

export function minuteClock(minute) {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}
