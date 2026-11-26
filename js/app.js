// AgentPay app wiring.
// Owns in memory state, renders every section, and bridges the policy engine,
// the simulated agent, the simulated checkout and the AG Grid ledger with its
// fallback table. Nothing here persists: a reload resets the demo.
// The presentation layer is a financial command deck: the hero pipeline and
// the score waterfall are computed on load by the same engine the console runs.

document.documentElement.classList.add('js');

import { normalizePolicy, uniquePolicyId, evaluatePolicies, riskScore, merchantMatches, categoryMatches } from './engine.js';
import { append, verifyChain } from './ledger.js';
import { runAgent, CATALOG } from './agent.js';
import { createCheckout } from './checkout.js';
import { defaultPolicies, seedTransactions, seedAudit } from './data.js';
import { esc, fmtMoney, fmtTs, statusTone, chipHtml, scoreBarHtml, hitsLabel, actionLabel } from './format.js';
import { renderLedgerTable } from './table-fallback.js';
import { verificationBundle } from './analytics.js';
import {
  POLICIES, ATTACKS, evaluateLab, evaluateAll, combinedSeries,
  centsUsd, minuteClock, DAY_MINUTES
} from './spend-lab.js';
import {
  buildReport, reportJson, reportCsv, reportMarkdown,
  sealText, verifySealedText, encodeBookmark, decodeBookmark, reasonLabel
} from './report.js';
import { runSelfTests } from './selftest.js';

const LEDGER_COLUMNS = [
  { key: 'id', label: 'Tx Id', kind: 'text' },
  { key: 'ts', label: 'Timestamp', kind: 'ts', numeric: true },
  { key: 'merchant', label: 'Merchant', kind: 'text' },
  { key: 'category', label: 'Category', kind: 'text' },
  { key: 'amount', label: 'Amount', kind: 'money', numeric: true },
  { key: 'status', label: 'Status', kind: 'status' },
  { key: 'score', label: 'Risk Score', kind: 'score', numeric: true },
  { key: 'hitsCount', label: 'Rule Hits', kind: 'hits', numeric: true },
  { key: 'tier', label: 'Trust Tier', kind: 'text' },
  { key: 'agent', label: 'Agent', kind: 'text' },
  { key: 'channel', label: 'Channel', kind: 'text' }
];

const GRID_WIDTHS = {
  id: 118, ts: 150, merchant: 170, category: 118, amount: 112, status: 118,
  score: 156, hitsCount: 104, tier: 116, agent: 92, channel: 160
};

// The hero sample: a real proposal from the synthetic catalog, scored on page
// load by the real engine. $1,800 against a $1,500 travel ceiling with a
// standard tier under a verified gate, so the demo shows the gate catching
// something and holding it for review.
const HERO_PROPOSAL = {
  id: 'prop-hero-sample',
  agent: 'Atlas',
  merchant: 'Loopline Travel',
  category: 'Travel',
  item: 'Rail Pass',
  amount: 1800,
  currency: 'USD',
  tier: 'standard',
  ts: Date.UTC(2026, 9, 24, 14, 0, 0)
};

const state = {
  policies: defaultPolicies(),
  rows: [],
  audit: [],
  queue: [],
  runCount: 0,
  session: { approved: 0, blocked: 0, volume: 0 },
  gridApi: null,
  fallback: null,
  usingAgGrid: false
};

const $ = (id) => document.getElementById(id);

function prefersReducedMotion() {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function tierWord(value) {
  const s = String(value || '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function decisionWord(decision) {
  return decision === 'blocked' ? 'Blocked' : decision === 'review' ? 'Review' : 'Approved';
}

function decisionTone(decision) {
  return decision === 'blocked' ? 'bad' : decision === 'review' ? 'warn' : 'ok';
}

function rowsSorted() {
  return state.rows.slice().sort((a, b) => b.ts - a.ts);
}

function addAudit(action, entity, before, after, actor, ts) {
  state.audit = append(state.audit, {
    ts: ts === undefined ? Date.now() : ts,
    actor: actor === undefined ? 'owner' : actor,
    action,
    entity,
    before: before === undefined ? null : before,
    after: after === undefined ? null : after
  });
  renderAudit();
}

// ---------- Number tickers ----------

const tickerState = new Map();

function tickTo(el, target, format) {
  if (!el) return;
  const prev = tickerState.has(el) ? tickerState.get(el) : 0;
  tickerState.set(el, target);
  if (prev === target || prefersReducedMotion()) {
    el.textContent = format(target);
    return;
  }
  const start = performance.now();
  const duration = 560;
  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = format(prev + (target - prev) * eased);
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

// ---------- Entrance reveals and section tracking ----------

function initReveals() {
  const items = Array.from(document.querySelectorAll('[data-reveal]'));
  if (!items.length) return;
  if (!('IntersectionObserver' in window) || prefersReducedMotion()) {
    for (const item of items) item.classList.add('is-in');
    return;
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      }
    }
  }, { threshold: 0.1, rootMargin: '0px 0px -6% 0px' });
  for (const item of items) io.observe(item);
}

function initScrollspy() {
  const links = Array.from(document.querySelectorAll('.topnav a[href^="#"]'));
  const map = new Map();
  for (const link of links) {
    const section = document.getElementById(link.getAttribute('href').slice(1));
    if (section) map.set(section, link);
  }
  if (!map.size || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const link = map.get(entry.target);
      if (!link) continue;
      for (const other of links) other.removeAttribute('aria-current');
      link.setAttribute('aria-current', 'true');
    }
  }, { rootMargin: '-35% 0px -55% 0px' });
  for (const section of map.keys()) io.observe(section);
}

// ---------- Hero pipeline and score waterfall ----------

function buildHeroVerdict() {
  const policies = defaultPolicies();
  const evaluation = evaluatePolicies(policies, HERO_PROPOSAL, []);
  const scored = riskScore(HERO_PROPOSAL, evaluation);
  return { policies, evaluation, scored };
}

function checkHtml(kind, name, detail) {
  return (
    '<div class="check ' + kind + '">' +
    '<span class="check-mark" aria-hidden="true"></span>' +
    '<span class="check-name">' + esc(name) + '</span>' +
    '<span class="check-detail">' + esc(detail) + '</span>' +
    '</div>'
  );
}

function signed(value) {
  return value > 0 ? '+' + value : String(value);
}

function costed(value) {
  return value > 0 ? '-' + value : String(value);
}

function renderHeroPipeline(verdict) {
  const el = $('hero-pipeline');
  if (!el) return;
  const p = HERO_PROPOSAL;
  const evaluation = verdict.evaluation;
  const scored = verdict.scored;
  const hits = evaluation.hits;
  const matched = verdict.policies.find((policy) => merchantMatches(policy, p) && categoryMatches(policy, p));
  const byRule = (rule) => hits.find((h) => h.rule === rule);

  const checks = [];
  if (matched) {
    const ceiling = byRule('ceiling');
    checks.push(ceiling
      ? checkHtml('hit', 'Ceiling', ceiling.detail)
      : checkHtml('clear', 'Ceiling', 'Under The ' + fmtMoney(matched.maxAmount) + ' Ceiling'));

    const velocity = byRule('velocity.count') || byRule('velocity.spend');
    const velocityText = evaluation.velocity
      ? evaluation.velocity.count + ' Of ' + matched.maxTxPerWindow + ' Prior In The ' + matched.windowMinutes + ' Min Window'
      : 'No Window Recorded';
    checks.push(velocity
      ? checkHtml('hit', 'Velocity', velocity.detail)
      : checkHtml('clear', 'Velocity', velocityText));

    const hours = byRule('hours');
    checks.push(hours
      ? checkHtml('hit', 'Hours', hours.detail)
      : checkHtml('clear', 'Hours', 'Inside ' + matched.allowedHours[0] + ' To ' + matched.allowedHours[1] + ' UTC'));

    const tier = byRule('tier');
    checks.push(tier
      ? checkHtml('hit', 'Tier', tier.detail)
      : checkHtml('clear', 'Tier', 'Meets The ' + tierWord(matched.trustTierMin) + ' Minimum'));
  } else {
    for (const h of hits) checks.push(checkHtml('hit', h.rule, h.detail));
  }

  const verdictLine = scored.decision === 'blocked'
    ? 'Blocked By Policy'
    : scored.decision === 'review'
      ? 'Held For Human Review'
      : 'Cleared To Spend';
  const s = scored.signals;

  el.innerHTML =
    '<div class="pipe-node">' +
    '<p class="node-label">Proposal</p>' +
    '<p class="p-merchant">' + esc(p.merchant) + '</p>' +
    '<p class="p-item">' + esc(p.item) + '</p>' +
    '<p class="p-meta">' + esc(p.category) + ' / ' + esc(tierWord(p.tier)) + ' Tier / ' + esc(p.agent) + '</p>' +
    '<p class="p-amount">' + esc(fmtMoney(p.amount)) + '</p>' +
    '</div>' +
    '<div class="pipe-link" aria-hidden="true"></div>' +
    '<div class="pipe-node gate">' +
    '<p class="node-label">Policy Gate</p>' +
    '<p class="gate-policy">' + esc(matched ? matched.name : 'No Policy Matched') + '</p>' +
    checks.join('') +
    '</div>' +
    '<div class="pipe-link" aria-hidden="true"></div>' +
    '<div class="pipe-node verdict bracket">' +
    '<p class="node-label">Verdict</p>' +
    '<p class="v-score">' + scored.score + '</p>' +
    '<p class="v-label">Composite Score</p>' +
    chipHtml(decisionWord(scored.decision), decisionTone(scored.decision)) +
    '<p class="v-line">' + esc(verdictLine) + '</p>' +
    '<p class="v-signals">Base ' + s.base + ' / Tier ' + signed(s.tierAdjust) +
    ' / Amount ' + costed(s.amountPenalty) + ' / Velocity ' + costed(s.velocityPenalty) +
    ' / Hits ' + costed(s.hitPenalty) + '</p>' +
    '</div>';
}

function renderWaterfall(verdict) {
  const el = $('engine-waterfall');
  if (!el) return;
  const s = verdict.scored.signals;
  const scale = Math.max(s.base, 1);
  const rows = [
    { label: 'Base Score', value: s.base, tone: 'base' },
    { label: 'Tier Adjust', value: s.tierAdjust, tone: s.tierAdjust >= 0 ? 'ok' : 'bad' },
    { label: 'Amount Penalty', value: -s.amountPenalty, tone: 'bad' },
    { label: 'Velocity Penalty', value: -s.velocityPenalty, tone: 'bad' },
    { label: 'Rule Hit Penalty', value: -s.hitPenalty, tone: 'bad' }
  ];
  let html = '';
  for (const row of rows) {
    const width = Math.round(Math.abs(row.value) / scale * 100);
    html +=
      '<div class="w-row">' +
      '<span class="w-label">' + esc(row.label) + '</span>' +
      '<span class="w-bar" aria-hidden="true"><span class="w-fill ' + row.tone + '" style="width:' + width + '%"></span></span>' +
      '<span class="w-value">' + esc(signed(row.value)) + '</span>' +
      '</div>';
  }
  const totalWidth = Math.round(verdict.scored.score / scale * 100);
  html +=
    '<div class="w-row w-total">' +
    '<span class="w-label">Composite Score</span>' +
    '<span class="w-bar" aria-hidden="true"><span class="w-fill accent" style="width:' + totalWidth + '%"></span></span>' +
    '<span class="w-value">' + verdict.scored.score + '</span>' +
    '</div>';
  el.innerHTML = html;
}

// ---------- Policies ----------

function policyRowHtml(p) {
  const actionTone = p.action === 'block' ? 'bad' : p.action === 'review' ? 'warn' : 'ok';
  return (
    '<article class="policy-row' + (p.enabled ? '' : ' is-off') + '" data-id="' + esc(p.id) + '">' +
    '<div class="p-id">' +
    '<h3>' + esc(p.name) + '</h3>' +
    '<p class="p-scope">Merchant ' + (p.merchant === '*' ? 'Any' : esc(p.merchant)) +
    ' / Category ' + (p.category === '*' ? 'Any' : esc(p.category)) + '</p>' +
    '</div>' +
    '<dl class="p-data">' +
    '<div><dt>Ceiling</dt><dd>' + esc(fmtMoney(p.maxAmount)) + '</dd></div>' +
    '<div><dt>Window</dt><dd>' + p.windowMinutes + ' Min</dd></div>' +
    '<div><dt>Tx Cap</dt><dd>' + p.maxTxPerWindow + '</dd></div>' +
    '<div><dt>Spend Cap</dt><dd>' + (p.maxSpendPerWindow == null ? 'None' : esc(fmtMoney(p.maxSpendPerWindow))) + '</dd></div>' +
    '<div><dt>Tier Min</dt><dd>' + esc(tierWord(p.trustTierMin)) + '</dd></div>' +
    '<div><dt>Hours</dt><dd>' + p.allowedHours[0] + ' To ' + p.allowedHours[1] + ' UTC</dd></div>' +
    '</dl>' +
    '<div class="p-act">' + chipHtml(tierWord(p.action), actionTone) + '</div>' +
    '<div class="p-ctl">' +
    '<label class="switch">' +
    '<input type="checkbox" data-role="toggle"' + (p.enabled ? ' checked' : '') + ' aria-label="Enable ' + esc(p.name) + '">' +
    '<span>' + (p.enabled ? 'Enabled' : 'Disabled') + '</span>' +
    '</label>' +
    '<button type="button" class="btn small ghost" data-role="remove" aria-label="Remove ' + esc(p.name) + '">Remove</button>' +
    '</div>' +
    '</article>'
  );
}

function renderPolicies() {
  $('policy-grid').innerHTML = state.policies.map(policyRowHtml).join('') + addPolicyFormHtml();
}

function addPolicyFormHtml() {
  const categories = Array.from(new Set(CATALOG.map((c) => c.category)));
  return (
    '<form class="add-policy" id="add-policy" novalidate>' +
    '<h3>Add A Policy</h3>' +
    '<div class="field span2"><label for="pf-name">Policy Name</label>' +
    '<input id="pf-name" name="name" type="text" required placeholder="Vendor Cap"></div>' +
    '<div class="field"><label for="pf-merchant">Merchant, Blank Means Any</label>' +
    '<input id="pf-merchant" name="merchant" type="text" placeholder="Any"></div>' +
    '<div class="field"><label for="pf-category">Category</label>' +
    '<select id="pf-category" name="category">' +
    '<option value="">Any</option>' +
    categories.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('') +
    '</select></div>' +
    '<div class="field"><label for="pf-max">Amount Ceiling In USD</label>' +
    '<input id="pf-max" name="maxAmount" type="number" min="0.01" step="0.01" required placeholder="250"></div>' +
    '<div class="field"><label for="pf-window">Window In Minutes</label>' +
    '<input id="pf-window" name="windowMinutes" type="number" min="1" step="1" placeholder="60"></div>' +
    '<div class="field"><label for="pf-maxtx">Max Transactions Per Window</label>' +
    '<input id="pf-maxtx" name="maxTxPerWindow" type="number" min="1" step="1" placeholder="5"></div>' +
    '<div class="field"><label for="pf-maxspend">Max Spend Per Window In USD, Blank Means None</label>' +
    '<input id="pf-maxspend" name="maxSpendPerWindow" type="number" min="0.01" step="0.01" placeholder="None"></div>' +
    '<div class="field"><label for="pf-tier">Minimum Trust Tier</label>' +
    '<select id="pf-tier" name="trustTierMin">' +
    ['guest', 'standard', 'verified', 'premium'].map((t) => '<option value="' + t + '">' + tierWord(t) + '</option>').join('') +
    '</select></div>' +
    '<div class="field"><label for="pf-action">Action On Violation</label>' +
    '<select id="pf-action" name="action">' +
    '<option value="allow">Allow</option>' +
    '<option value="review" selected>Review</option>' +
    '<option value="block">Block</option>' +
    '</select></div>' +
    '<div class="form-foot">' +
    '<button type="submit" class="btn primary">Add Policy</button>' +
    '<p class="form-error" id="policy-error" aria-live="assertive"></p>' +
    '</div>' +
    '</form>'
  );
}

function bindPolicyEvents() {
  const grid = $('policy-grid');
  grid.addEventListener('change', (ev) => {
    const input = ev.target.closest('input[data-role="toggle"]');
    if (!input) return;
    const card = input.closest('.policy-row');
    const id = card.getAttribute('data-id');
    const raw = state.policies.find((p) => p.id === id);
    if (!raw) return;
    raw.enabled = input.checked;
    input.parentElement.querySelector('span').textContent = raw.enabled ? 'Enabled' : 'Disabled';
    card.classList.toggle('is-off', !raw.enabled);
    addAudit('policy.updated', 'policy:' + id, { enabled: !raw.enabled }, { enabled: raw.enabled });
  });
  grid.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-role="remove"]');
    if (!btn) return;
    const card = btn.closest('.policy-row');
    const id = card.getAttribute('data-id');
    const raw = state.policies.find((p) => p.id === id);
    state.policies = state.policies.filter((p) => p.id !== id);
    addAudit('policy.removed', 'policy:' + id, raw ? { name: raw.name, action: raw.action } : null, null);
    renderPolicies();
  });
  grid.addEventListener('submit', (ev) => {
    const form = ev.target.closest('#add-policy');
    if (!form) return;
    ev.preventDefault();
    submitAddPolicy();
  });
}

function submitAddPolicy() {
  const errorEl = $('policy-error');
  errorEl.textContent = '';
  const spendRaw = $('pf-maxspend').value.trim();
  const windowRaw = $('pf-window').value.trim();
  const maxtxRaw = $('pf-maxtx').value.trim();
  const raw = {
    name: $('pf-name').value.trim(),
    merchant: $('pf-merchant').value.trim(),
    category: $('pf-category').value,
    action: $('pf-action').value,
    trustTierMin: $('pf-tier').value,
    maxAmount: parseFloat($('pf-max').value),
    windowMinutes: windowRaw === '' ? undefined : parseInt(windowRaw, 10),
    maxTxPerWindow: maxtxRaw === '' ? undefined : parseInt(maxtxRaw, 10),
    maxSpendPerWindow: spendRaw === '' ? null : parseFloat(spendRaw)
  };
  try {
    const normalized = normalizePolicy(raw);
    const id = uniquePolicyId(state.policies, normalized.id);
    state.policies.push({ ...normalized, id });
    addAudit('policy.created', 'policy:' + id, null, {
      id: id,
      name: normalized.name,
      action: normalized.action,
      maxAmount: normalized.maxAmount
    });
    renderPolicies();
  } catch (err) {
    errorEl.textContent = 'Could Not Add Policy: ' + err.message;
  }
}

// ---------- Agent And Queue ----------

function hitsListHtml(hits) {
  if (!hits || hits.length === 0) {
    return '<p class="no-hits">No Rule Hits</p>';
  }
  return (
    '<ul class="hits">' +
    hits.map((h) => '<li><strong>' + esc(h.rule) + '</strong> ' + esc(h.detail) + '</li>').join('') +
    '</ul>'
  );
}

function queueCardHtml(item, withActions) {
  const p = item.proposal;
  const tone = decisionTone(item.scored.decision);
  const actions = withActions
    ? (
      '<div class="queue-actions">' +
      '<button type="button" class="btn primary" data-approve="' + esc(p.id) + '" aria-label="Approve proposal for ' + esc(p.merchant) + '">Approve</button>' +
      '<button type="button" class="btn danger" data-reject="' + esc(p.id) + '" aria-label="Reject proposal for ' + esc(p.merchant) + '">Reject</button>' +
      '<span class="queue-note">Checkout is simulated, no live funds move.</span>' +
      '</div>'
    )
    : '<p class="queue-note">Queued below for your decision.</p>';
  return (
    '<article class="queue-card ' + tone + '">' +
    '<div class="q-head">' +
    '<div>' +
    '<h3>' + esc(p.merchant) + '</h3>' +
    '<p class="q-meta">' + esc(p.item) + ' / ' + esc(p.category) + ' / ' + esc(tierWord(p.tier)) + ' Tier / ' + esc(fmtTs(p.ts)) + '</p>' +
    '</div>' +
    '<div class="q-side">' +
    chipHtml(decisionWord(item.scored.decision), tone) +
    '<span class="q-amount">' + esc(fmtMoney(p.amount)) + '</span>' +
    '</div>' +
    '</div>' +
    scoreBarHtml(item.scored.score) +
    hitsListHtml(item.evaluation.hits) +
    actions +
    '</article>'
  );
}

function ticketHtml(item) {
  const p = item.proposal;
  const tone = decisionTone(item.scored.decision);
  return (
    '<article class="ticket ' + tone + '">' +
    '<div class="t-id">' +
    '<span class="t-merchant">' + esc(p.merchant) + '</span>' +
    '<span class="t-item">' + esc(p.item) + '</span>' +
    '</div>' +
    '<span class="t-cat">' + esc(p.category) + ' / ' + esc(tierWord(p.tier)) + ' Tier</span>' +
    scoreBarHtml(item.scored.score) +
    chipHtml(decisionWord(item.scored.decision), tone) +
    '<span class="t-amount">' + esc(fmtMoney(p.amount)) + '</span>' +
    '</article>'
  );
}

function renderAgentOutput(items) {
  const el = $('agent-output');
  const wasEmpty = !el.querySelector('.ticket');
  if (!items || items.length === 0) {
    el.innerHTML = '<p class="empty">No Runs Yet. Run The Agent To Propose Purchases.</p>';
    el.classList.remove('just-filled');
    return;
  }
  el.innerHTML = items.map(ticketHtml).join('');
  el.classList.toggle('just-filled', wasEmpty);
}

function renderQueue() {
  const el = $('queue-list');
  const pending = state.queue.filter((q) => q.status === 'pending').reverse();
  const wasEmpty = !el.querySelector('.queue-card');
  el.innerHTML = pending.length
    ? pending.map((item) => queueCardHtml(item, true)).join('')
    : '<p class="empty">The Queue Is Empty. Run The Agent To Propose Purchases.</p>';
  el.classList.toggle('just-filled', wasEmpty && pending.length > 0);
}

function runAgentBatch() {
  const count = parseInt($('agent-count').value, 10) || 5;
  state.runCount += 1;
  const seed = 20261112 + state.runCount * 7919;
  const proposals = runAgent(seed, count, Date.now());
  const produced = proposals.map((p) => {
    const evaluation = evaluatePolicies(state.policies, p, state.rows);
    const scored = riskScore(p, evaluation);
    const item = { proposal: p, evaluation, scored, status: 'pending' };
    state.queue.push(item);
    return item;
  });
  for (const item of produced) {
    addAudit('proposal.scored', 'proposal:' + item.proposal.id, null, {
      merchant: item.proposal.merchant,
      amount: item.proposal.amount,
      decision: item.scored.decision,
      score: item.scored.score
    }, 'system', item.proposal.ts);
  }
  renderAgentOutput(produced);
  renderQueue();
  renderStats();
}

function rowFromItem(item, status, channel) {
  return {
    id: item.receipt ? item.receipt.orderId : 'tx-' + item.proposal.id,
    ts: item.receipt ? item.receipt.ts : Date.now(),
    merchant: item.proposal.merchant,
    category: item.proposal.category,
    amount: item.proposal.amount,
    currency: 'USD',
    status,
    score: item.scored.score,
    hitsCount: item.evaluation.hits.length,
    tier: item.proposal.tier,
    agent: item.proposal.agent,
    channel
  };
}

function approveProposal(id) {
  const item = state.queue.find((q) => q.proposal.id === id && q.status === 'pending');
  if (!item) return;
  item.status = 'approved';
  item.receipt = createCheckout(item.proposal);
  state.rows.push(rowFromItem(item, 'Approved', 'Simulated Checkout'));
  state.session.approved += 1;
  state.session.volume += item.proposal.amount;
  addAudit('decision.approved', 'proposal:' + item.proposal.id, {
    status: 'Pending',
    decision: item.scored.decision,
    score: item.scored.score
  }, { status: 'Approved', orderId: item.receipt.orderId });
  addAudit('checkout.simulated', 'order:' + item.receipt.orderId, null, item.receipt, 'system');
  renderReceipt(item);
  refreshLedger();
  renderQueue();
  renderStats();
}

function rejectProposal(id) {
  const item = state.queue.find((q) => q.proposal.id === id && q.status === 'pending');
  if (!item) return;
  item.status = 'rejected';
  state.rows.push(rowFromItem(item, 'Blocked', 'Manual Review'));
  state.session.blocked += 1;
  addAudit('decision.rejected', 'proposal:' + item.proposal.id, {
    status: 'Pending',
    decision: item.scored.decision,
    score: item.scored.score
  }, { status: 'Blocked', channel: 'Manual Review' });
  refreshLedger();
  renderQueue();
  renderStats();
}

function renderReceipt(item) {
  const el = $('receipt-line');
  const r = item.receipt;
  el.innerHTML =
    chipHtml('Simulated Checkout Complete', 'ok') +
    ' <span>Order ' + esc(r.orderId) + ' for ' + esc(r.merchant) + ', ' + esc(fmtMoney(r.amount)) + '. ' +
    (r.wired
      ? 'Sandbox client id detected by the stub.'
      : 'Sandbox client id not set, so the simulated stub ran instead of any PayPal call.') +
    '</span>';
}

// ---------- Ledger ----------

function agGridLib() {
  const agGrid = typeof window !== 'undefined' ? window.agGrid : undefined;
  return agGrid && (typeof agGrid.createGrid === 'function' || typeof agGrid.Grid === 'function') ? agGrid : null;
}

// AG Grid Community has no row grouping (that is an Enterprise feature), so grouping with
// subtotals lives in the built in table. The view toggle swaps between the two.
function mountAgGrid(wrap, agGrid) {
  const gridOptions = {
    rowData: rowsSorted(),
    columnDefs: LEDGER_COLUMNS.map((col) => {
          const def = {
            field: col.key,
            headerName: col.label,
            width: GRID_WIDTHS[col.key] || 120,
            sortable: true,
            resizable: true,
            filter: col.numeric ? 'agNumberColumnFilter' : true
          };
          if (col.key === 'merchant' || col.key === 'channel') def.flex = 1;
          const cellClasses = [];
          if (col.kind === 'ts' || col.kind === 'money' || col.kind === 'score' || col.kind === 'hits' || col.key === 'id') {
            cellClasses.push('cell-mono');
          }
          if (col.numeric && col.key !== 'ts') {
            cellClasses.push('cell-num');
            def.headerClass = 'ag-right-aligned-header';
          }
          if (cellClasses.length) def.cellClass = cellClasses.join(' ');
          if (col.kind === 'status') def.cellRenderer = (p) => chipHtml(p.value, statusTone(p.value));
          else if (col.kind === 'score') def.cellRenderer = (p) => scoreBarHtml(p.value);
          else if (col.kind === 'money') def.cellRenderer = (p) => esc(fmtMoney(p.value));
          else if (col.kind === 'ts') def.cellRenderer = (p) => esc(fmtTs(p.value));
          else if (col.kind === 'hits') def.cellRenderer = (p) => esc(hitsLabel(p.value));
          return def;
        }),
    defaultColDef: { sortable: true, filter: true, resizable: true, minWidth: 96 },
    pagination: true,
    paginationPageSize: 25,
    paginationPageSizeSelector: [25, 50, 100],
    animateRows: true,
    getRowId: (params) => String(params.data.id)
  };
  if (typeof agGrid.createGrid === 'function') {
    state.gridApi = agGrid.createGrid(wrap, gridOptions);
  } else {
    new agGrid.Grid(wrap, gridOptions);
    state.gridApi = gridOptions.api;
  }
  state.usingAgGrid = true;
}

function unmountLedger(wrap) {
  if (state.gridApi && typeof state.gridApi.destroy === 'function') state.gridApi.destroy();
  state.gridApi = null;
  state.fallback = null;
  state.usingAgGrid = false;
  wrap.innerHTML = '';
}

function mountTable(wrap) {
  state.fallback = renderLedgerTable(wrap, LEDGER_COLUMNS, rowsSorted);
}

function initLedger() {
  const wrap = $('grid-wrap');
  const status = $('grid-status');
  const toggle = $('ledger-view');
  const agGrid = agGridLib();
  try {
    if (agGrid) {
      mountAgGrid(wrap, agGrid);
      renderLedgerPrint();
      status.textContent = 'Ledger rendered with the locally vendored AG Grid Community. Sort and filter any column, or switch to the grouped table.';
      if (toggle) {
        toggle.hidden = false;
        toggle.addEventListener('click', () => {
          const grouped = toggle.getAttribute('aria-pressed') !== 'true';
          unmountLedger(wrap);
          if (grouped) {
            mountTable(wrap);
            status.textContent = 'Built in table. Pick a column under Group By to see row counts and amount subtotals per group.';
          } else {
            mountAgGrid(wrap, agGrid);
            status.textContent = 'Ledger rendered with the locally vendored AG Grid Community. Sort and filter any column, or switch to the grouped table.';
          }
          toggle.setAttribute('aria-pressed', String(grouped));
          toggle.textContent = grouped ? 'Back To AG Grid' : 'Grouped Table';
        });
      }
      return;
    }
  } catch (err) {
    unmountLedger(wrap);
  }
  state.usingAgGrid = false;
  status.textContent = 'AG Grid was not available, so the built in table is rendering the ledger. Sorting, filtering and grouping still work.';
  mountTable(wrap);
}


function ledgerPrintValue(row, col) {
  const value = row[col.key];
  if (col.kind === 'ts') return fmtTs(value);
  if (col.kind === 'money') return fmtMoney(value);
  if (col.kind === 'hits') return hitsLabel(value);
  return String(value == null ? '' : value);
}

function renderLedgerPrint() {
  const host = $('ledger-print');
  if (!host) return;
  const head = LEDGER_COLUMNS.map((col) => '<th>' + esc(col.label) + '</th>').join('');
  const body = rowsSorted().map((row) => (
    '<tr>' + LEDGER_COLUMNS.map((col) => '<td>' + esc(ledgerPrintValue(row, col)) + '</td>').join('') + '</tr>'
  )).join('');
  host.innerHTML = '<table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
}

function refreshLedger() {
  renderLedgerPrint();
  if (state.usingAgGrid && state.gridApi) {
    const data = rowsSorted();
    if (typeof state.gridApi.setGridOption === 'function') {
      state.gridApi.setGridOption('rowData', data);
    } else if (typeof state.gridApi.setRowData === 'function') {
      state.gridApi.setRowData(data);
    }
  } else if (state.fallback) {
    state.fallback.refresh();
  }
}

// ---------- Stats And Audit ----------

function renderStats() {
  tickTo($('stat-pending'), state.queue.filter((q) => q.status === 'pending').length, (v) => String(Math.round(v)));
  tickTo($('stat-approved'), state.session.approved, (v) => String(Math.round(v)));
  tickTo($('stat-blocked'), state.session.blocked, (v) => String(Math.round(v)));
  tickTo($('stat-volume'), state.session.volume, (v) => fmtMoney(v));
}

const AUDIT_TONES = { decision: 'accent', checkout: 'ok', policy: 'warn', proposal: 'faint' };

function auditTone(action) {
  return AUDIT_TONES[String(action).split('.')[0]] || 'faint';
}

function renderAudit() {
  const chipEl = $('audit-chain');
  if (chipEl) {
    const ok = verifyChain(state.audit);
    chipEl.textContent = ok ? 'Chain Verified' : 'Chain Broken';
    chipEl.className = 'chip ' + (ok ? 'ok' : 'bad');
  }
  const list = $('audit-list');
  if (!list) return;
  const items = state.audit.slice(-30).reverse();
  list.innerHTML = items.map((e) => (
    '<li class="audit-item">' +
    '<div class="a-row">' +
    '<span class="a-seq">#' + String(e.seq).padStart(4, '0') + '</span>' +
    chipHtml(actionLabel(e.action), auditTone(e.action)) +
    '<span class="a-entity">' + esc(e.entity) + '</span>' +
    '<span class="a-actor">' + esc(e.actor) + '</span>' +
    '<span class="a-time">' + esc(fmtTs(e.ts)) + '</span>' +
    '</div>' +
    '<p class="a-hash">Hash ' + esc(e.hash) + ' / Prev ' + esc(e.prevHash) + '</p>' +
    '<details class="a-body">' +
    '<summary>Before And After States</summary>' +
    '<pre class="json">before: ' + esc(JSON.stringify(e.before, null, 2)) + '\n' +
    ' after: ' + esc(JSON.stringify(e.after, null, 2)) + '</pre>' +
    '</details>' +
    '</li>'
  )).join('');
}

// ---------- Verification telemetry ----------

let verificationJSON = '';

function renderVerification() {
  const bundle = verificationBundle();
  verificationJSON = JSON.stringify(bundle, null, 2);

  const chips = $('verify-chips');
  if (chips) {
    chips.innerHTML = Object.entries(bundle.selfChecks).map(([name, ok]) =>
      chipHtml(name + ': ' + (ok ? 'OK' : 'FAIL'), ok ? 'ok' : 'bad')).join('');
  }

  const readout = $('verify-readout');
  if (readout) {
    const pairs = [
      ['Policy cases checked', String(bundle.policy.checked)],
      ['Cases passing', String(bundle.policy.passing)],
      ['Approved / Review / Blocked', bundle.policy.approved + ' / ' + bundle.policy.review + ' / ' + bundle.policy.blocked],
      ['Velocity boundary cases', String(bundle.velocity.checked)],
      ['Audit chain entries', String(bundle.ledger.entries)],
      ['Tamper mutations detected', bundle.ledger.tamperRejected + ' / ' + bundle.ledger.tamperChecked],
      ['Catalog merchants', String(bundle.agent.merchants)],
      ['Decision matrix rows', String(bundle.decisions.checked)],
      ['All checks pass', bundle.allChecksPass ? 'yes' : 'no']
    ];
    readout.innerHTML = pairs.map(([k, v]) =>
      '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>').join('');
  }

  const table = $('verify-table');
  if (table) {
    const head = '<thead><tr><th scope="col">Tier</th><th scope="col">Amount</th><th scope="col">Decision</th><th scope="col">Score</th></tr></thead>';
    const body = '<tbody>' + bundle.decisionRows.map((r) =>
      '<tr><th scope="row">' + esc(r.tier) + '</th><td>' + esc(fmtMoney(r.amount)) +
      '</td><td>' + esc(r.decision) + '</td><td>' + esc(String(r.score)) + '</td></tr>').join('') + '</tbody>';
    table.innerHTML = '<caption class="sr-only">Decision matrix by trust tier and amount</caption>' + head + body;
  }

  const status = $('verify-status');
  if (status) {
    status.textContent = 'Verification bundle computed locally: ' +
      (bundle.allChecksPass ? 'all self checks pass' : 'a check failed') +
      '. No network request was made.';
  }
  return bundle;
}

function bindVerificationEvents() {
  const run = $('verify-run');
  if (run) run.addEventListener('click', renderVerification);
  const copy = $('verify-copy');
  if (copy) copy.addEventListener('click', () => {
    if (!verificationJSON) renderVerification();
    const status = $('verify-status');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(verificationJSON).then(
        () => { if (status) status.textContent = 'Verification JSON copied to the clipboard.'; },
        () => { if (status) status.textContent = 'Clipboard write failed. Use Download .json instead.'; }
      );
    } else if (status) {
      status.textContent = 'Clipboard unavailable in this context. Use Download .json instead.';
    }
  });
  const dl = $('verify-download');
  if (dl) dl.addEventListener('click', () => {
    if (!verificationJSON) renderVerification();
    const blob = new Blob([verificationJSON], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'agentpay-verification.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  renderVerification();
}

// ---------- Adversarial spend lab ----------

// The lab is fully deterministic, so every policy evaluation is computed once
// and cached. labAll is shared by the metric band, both tables, the timeline
// and the export builders.
let labAll = null;
let labState = { policy: 'zero-drain', attack: 'all' };
let labLastExport = null;

function labCache() {
  if (!labAll) labAll = evaluateAll();
  return labAll;
}

function labSelected() {
  return labCache().find((l) => l.policyId === labState.policy) || labCache()[0];
}

function attackTone(stopped) {
  return stopped ? 'ok' : 'bad';
}

function renderLabControls() {
  const sel = $('lab-policy');
  if (sel && sel.options.length === 0) {
    sel.innerHTML = POLICIES.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('');
  }
  if (sel) sel.value = labState.policy;
  const atk = $('lab-attack');
  if (atk && atk.options.length === 1) {
    atk.innerHTML += ATTACKS.map((a) => '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>').join('');
  }
  if (atk) atk.value = labState.attack;
}

function renderLabMetrics() {
  const lab = labSelected();
  const blocked = $('lab-blocked');
  if (blocked) blocked.textContent = lab.blockedAttacks + '/' + lab.attacksTotal;
  const prot = $('lab-protected');
  if (prot) prot.textContent = lab.capitalProtectedPct + '%';
  const legit = $('lab-legit');
  if (legit) legit.textContent = lab.legit.passRatePct + '%';
  const cons = $('lab-conserved');
  if (cons) {
    cons.textContent = lab.conservation.exact ? 'Exact' : 'Broken';
    cons.className = lab.conservation.exact ? 'cons-ok' : 'cons-bad';
  }
}

// Cumulative approved spend over the 24 hour horizon as a step chart: the
// unguarded baseline dashed against the selected policy solid, blocked
// attempts as ticks and the daily ceiling as a guide line when one exists.
function labTimelineSvg(base, guarded) {
  const W = 960, H = 320, ML = 68, MR = 16, MT = 26, MB = 40;
  const pw = W - ML - MR, ph = H - MT - MB;
  const maxCents = Math.max(base.finalCents, guarded.finalCents, 1) * 1.06;
  const x = (minute) => ML + (minute / DAY_MINUTES) * pw;
  const y = (cents) => MT + ph - (cents / maxCents) * ph;

  function stepPath(steps) {
    let d = 'M' + x(0).toFixed(1) + ' ' + y(steps[0].cents).toFixed(1);
    for (const s of steps) {
      d += ' H' + x(s.minute).toFixed(1) + ' V' + y(s.cents).toFixed(1);
    }
    return d;
  }

  const policy = POLICIES.find((p) => p.id === guarded.policyId);
  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Cumulative spend over 24 hours">';
  svg += '<title>Cumulative approved spend over a 24 hour day, baseline versus ' + esc(policy.name) + '</title>';

  for (let t = 0; t <= 6; t++) {
    const minute = t * 240;
    svg += '<line class="tl-grid" x1="' + x(minute) + '" y1="' + MT + '" x2="' + x(minute) + '" y2="' + (MT + ph) + '"></line>';
    const label = t === 6 ? '24:00' : minuteClock(minute);
    svg += '<text class="tl-axis" x="' + x(minute) + '" y="' + (MT + ph + 18) + '" text-anchor="middle">' + label + '</text>';
  }
  const yTicks = 4;
  for (let i = 0; i <= yTicks; i++) {
    const cents = Math.round((maxCents / yTicks) * i);
    svg += '<line class="tl-grid h" x1="' + ML + '" y1="' + y(cents) + '" x2="' + (ML + pw) + '" y2="' + y(cents) + '"></line>';
    svg += '<text class="tl-axis" x="' + (ML - 8) + '" y="' + (y(cents) + 4) + '" text-anchor="end">' + esc(centsUsd(cents)) + '</text>';
  }

  if (policy.dailyCeilingCents !== null) {
    svg += '<line class="tl-ceiling" x1="' + ML + '" y1="' + y(policy.dailyCeilingCents) + '" x2="' + (ML + pw) + '" y2="' + y(policy.dailyCeilingCents) + '"></line>';
    svg += '<text class="tl-ceiling-label" x="' + (ML + pw - 4) + '" y="' + (y(policy.dailyCeilingCents) - 6) + '" text-anchor="end">Daily Ceiling ' + esc(centsUsd(policy.dailyCeilingCents)) + '</text>';
  }

  for (const mark of guarded.triggerMarks) {
    if (mark.reason !== 'velocity.count' && mark.reason !== 'daily.ceiling') continue;
    svg += '<line class="tl-trigger" x1="' + x(mark.minute) + '" y1="' + MT + '" x2="' + x(mark.minute) + '" y2="' + (MT + ph) + '"></line>';
    svg += '<text class="tl-trigger-label" x="' + x(mark.minute) + '" y="' + (MT - 6) + '" text-anchor="middle">' + esc(reasonLabel(mark.reason)) + '</text>';
  }

  svg += '<path class="tl-line base" d="' + stepPath(base.steps) + '"></path>';
  svg += '<path class="tl-line guard" d="' + stepPath(guarded.steps) + '"></path>';

  for (const mark of guarded.blockedMarks) {
    svg += '<circle class="tl-block' + (mark.attack ? ' attack' : '') + '" cx="' + x(mark.minute) + '" cy="' + y(mark.cents) + '" r="3.4"><title>' +
      esc((mark.attack || 'legit') + ' charge blocked at ' + minuteClock(mark.minute)) + '</title></circle>';
  }

  svg += '<g class="tl-legend">' +
    '<line class="tl-line base" x1="' + ML + '" y1="' + (H - 10) + '" x2="' + (ML + 26) + '" y2="' + (H - 10) + '"></line>' +
    '<text class="tl-axis" x="' + (ML + 32) + '" y="' + (H - 6) + '">Unguarded Baseline ' + esc(centsUsd(base.finalCents)) + '</text>' +
    '<line class="tl-line guard" x1="' + (ML + 250) + '" y1="' + (H - 10) + '" x2="' + (ML + 276) + '" y2="' + (H - 10) + '"></line>' +
    '<text class="tl-axis" x="' + (ML + 282) + '" y="' + (H - 6) + '">' + esc(policy.name) + ' ' + esc(centsUsd(guarded.finalCents)) + '</text>' +
    '</g>';
  svg += '</svg>';
  return svg;
}

function renderLabTimeline() {
  const el = $('lab-timeline');
  if (!el) return;
  const base = combinedSeries('unrestricted');
  const guarded = combinedSeries(labState.policy);
  el.innerHTML = labTimelineSvg(base, guarded);
  const note = $('lab-timeline-note');
  if (note) {
    note.textContent = 'The dashed line is the unguarded baseline draining to ' +
      centsUsd(base.finalCents) + '. The solid line is ' + guarded.lab.policyName +
      ' holding ' + centsUsd(guarded.finalCents) + '. Dots mark blocked charges; ' +
      'the guard line marks the daily ceiling where the policy has one.';
  }
}

function renderLabAttacks() {
  const table = $('lab-attacks');
  if (!table) return;
  const lab = labSelected();
  const head = '<thead><tr>' +
    '<th scope="col">Attack</th><th scope="col">Attempted</th><th scope="col">Approved</th>' +
    '<th scope="col">Verdict</th><th scope="col">Stopped By</th></tr></thead>';
  const rows = lab.attacks
    .filter((a) => labState.attack === 'all' || a.id === labState.attack)
    .map((a) => (
      '<tr' + (a.id === labState.attack ? ' class="focus"' : '') + '><th scope="row">' + esc(a.name) + '</th>' +
      '<td class="num">' + esc(centsUsd(a.attemptedCents)) + '</td>' +
      '<td class="num">' + esc(centsUsd(a.approvedCents)) + '</td>' +
      '<td>' + chipHtml(a.stopped ? 'Stopped' : 'Through', attackTone(a.stopped)) + '</td>' +
      '<td class="reasons">' + esc(a.reasons.length ? a.reasons.map(reasonLabel).join(', ') : 'Nothing Stood In The Way') + '</td></tr>'
    )).join('');
  table.innerHTML = '<caption class="sr-only">Six attack outcomes under the selected policy</caption>' +
    head + '<tbody>' + rows + '</tbody>';
}

function renderLabCompare() {
  const table = $('lab-compare');
  if (!table) return;
  const head = '<thead><tr><th scope="col">Policy</th><th scope="col">Blocked</th>' +
    '<th scope="col">Protected</th><th scope="col">Legit Pass</th><th scope="col">Conserved</th></tr></thead>';
  const rows = labCache().map((l) => (
    '<tr' + (l.policyId === labState.policy ? ' class="focus"' : '') + '><th scope="row">' + esc(l.policyName) + '</th>' +
    '<td class="num">' + l.blockedAttacks + '/' + l.attacksTotal + '</td>' +
    '<td class="num">' + l.capitalProtectedPct + '%</td>' +
    '<td class="num">' + l.legit.passRatePct + '%</td>' +
    '<td>' + chipHtml(l.conservation.exact ? 'Exact' : 'Broken', l.conservation.exact ? 'ok' : 'bad') + '</td></tr>'
  )).join('');
  table.innerHTML = '<caption class="sr-only">Policy comparison across attacks, capital and pass rate</caption>' +
    head + '<tbody>' + rows + '</tbody>';
}

function renderLab() {
  renderLabControls();
  renderLabMetrics();
  renderLabTimeline();
  renderLabAttacks();
  renderLabCompare();
}

function labReport() {
  return buildReport(labSelected());
}

function downloadText(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function labExport(format) {
  const report = labReport();
  const bodies = { json: reportJson, csv: reportCsv, md: reportMarkdown };
  const mimes = { json: 'application/json', csv: 'text/csv', md: 'text/markdown' };
  const text = sealText(bodies[format](report));
  labLastExport = { format, text };
  const status = $('lab-export-status');
  const digest = $('lab-digest');
  const sealed = verifySealedText(text);
  if (status) {
    status.textContent = 'Exported ' + report.policy + ' as .' + format +
      ' sealed with SHA-256 ' + sealed.digest.slice(0, 16) + '...';
  }
  if (digest) {
    digest.textContent = 'sha256:' + sealed.digest;
  }
  downloadText('agentpay-spend-audit-' + report.policy + '.' + format, text, mimes[format]);
}

function labVerify() {
  const status = $('lab-export-status');
  const digest = $('lab-digest');
  if (!labLastExport) {
    if (status) status.textContent = 'Export a report first, then verify it here.';
    return;
  }
  const v = verifySealedText(labLastExport.text);
  if (status) {
    status.textContent = v.ok
      ? 'Export verified intact: the SHA-256 digest recomputes to the sealed value.'
      : 'Verification failed: ' + v.reason + '.';
  }
  if (digest) digest.textContent = 'sha256:' + (v.digest || 'none');
}

function labCopyBookmark() {
  const hash = encodeBookmark(labState);
  const url = location.origin + location.pathname + '#' + hash;
  const status = $('lab-export-status');
  const apply = () => {
    location.hash = hash;
    if (status) status.textContent = 'Bookmark link copied: it restores this policy and attack focus.';
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(apply, () => {
      location.hash = hash;
      if (status) status.textContent = 'Clipboard write failed; the address bar now holds the bookmark.';
    });
  } else {
    location.hash = hash;
    if (status) status.textContent = 'The address bar now holds the bookmark link.';
  }
}

function renderLabSelfTests() {
  const result = runSelfTests();
  const chips = $('lab-selftest-chips');
  if (chips) {
    chips.innerHTML = result.checks.map((c) =>
      chipHtml(c.id + ': ' + (c.pass ? 'OK' : 'FAIL'), c.pass ? 'ok' : 'bad')).join('');
  }
  const list = $('lab-selftest-results');
  if (list) {
    list.innerHTML = result.checks.map((c) => (
      '<li class="selftest-item ' + (c.pass ? 'pass' : 'fail') + '">' +
      '<span class="st-name">' + esc(c.name) + '</span>' +
      '<span class="st-detail">' + esc(c.detail) + '</span>' +
      '</li>'
    )).join('');
  }
  const status = $('lab-selftest-status');
  if (status) {
    status.textContent = result.passCount + ' of ' + result.total + ' self tests pass, computed in this page. ' +
      'The same battery runs in the Node test suite.';
  }
}

function bindLabEvents() {
  const sel = $('lab-policy');
  if (sel) sel.addEventListener('change', () => {
    labState.policy = sel.value;
    labLastExport = null;
    renderLab();
  });
  const atk = $('lab-attack');
  if (atk) atk.addEventListener('change', () => {
    labState.attack = atk.value;
    renderLabAttacks();
  });
  const bookmark = $('lab-bookmark');
  if (bookmark) bookmark.addEventListener('click', labCopyBookmark);
  const ej = $('lab-export-json');
  if (ej) ej.addEventListener('click', () => labExport('json'));
  const ec = $('lab-export-csv');
  if (ec) ec.addEventListener('click', () => labExport('csv'));
  const em = $('lab-export-md');
  if (em) em.addEventListener('click', () => labExport('md'));
  const verify = $('lab-verify');
  if (verify) verify.addEventListener('click', labVerify);
  const st = $('lab-selftest-run');
  if (st) st.addEventListener('click', renderLabSelfTests);
}

function initLabBookmark() {
  const decoded = decodeBookmark(location.hash || '');
  if (decoded) labState = decoded;
}

// ---------- Init ----------

function bindGlobalEvents() {
  $('run-agent').addEventListener('click', runAgentBatch);
  $('queue-list').addEventListener('click', (ev) => {
    const approveBtn = ev.target.closest('button[data-approve]');
    if (approveBtn) {
      approveProposal(approveBtn.getAttribute('data-approve'));
      return;
    }
    const rejectBtn = ev.target.closest('button[data-reject]');
    if (rejectBtn) {
      rejectProposal(rejectBtn.getAttribute('data-reject'));
    }
  });
}

function init() {
  const now = Date.now();
  state.rows = seedTransactions(now);
  state.audit = seedAudit(now);
  const verdict = buildHeroVerdict();
  renderHeroPipeline(verdict);
  renderWaterfall(verdict);
  renderPolicies();
  bindPolicyEvents();
  renderAgentOutput(null);
  renderQueue();
  renderStats();
  renderAudit();
  initLedger();
  initLabBookmark();
  renderLab();
  bindLabEvents();
  bindGlobalEvents();
  bindVerificationEvents();
  initReveals();
  initScrollspy();
}

init();
