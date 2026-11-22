import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSelfTests } from '../js/selftest.js';

const result = runSelfTests();
const checkFor = (id) => result.checks.find((c) => c.id === id);

test('SELF 01: the battery reports all checks passing', () => {
  assert.equal(result.allPass, true);
});

test('SELF 02: pass count equals the total', () => {
  assert.equal(result.passCount, result.total);
});

test('SELF 03: the battery holds at least fourteen checks', () => {
  assert.ok(result.total >= 14);
});

test('SELF 04: every check carries id, name, pass and detail', () => {
  for (const c of result.checks) {
    assert.ok(typeof c.id === 'string' && c.id.length > 0);
    assert.ok(typeof c.name === 'string' && c.name.length > 3);
    assert.equal(typeof c.pass, 'boolean');
    assert.ok(typeof c.detail === 'string' && c.detail.length > 0);
  }
});

test('SELF 05: check ids are unique', () => {
  const ids = result.checks.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('SELF 06: the battery is deterministic across runs', () => {
  const again = runSelfTests();
  assert.deepEqual(again, result);
});

test('SELF 07: conservation check passes', () => {
  assert.equal(checkFor('conservation').pass, true);
});

test('SELF 08: integer cents check passes', () => {
  assert.equal(checkFor('integer-cents').pass, true);
});

test('SELF 09: idempotency check passes', () => {
  assert.equal(checkFor('idempotency').pass, true);
});

test('SELF 10: daily cap check passes', () => {
  assert.equal(checkFor('daily-cap').pass, true);
});

test('SELF 11: monotonicity check passes', () => {
  assert.equal(checkFor('monotonicity').pass, true);
});

test('SELF 12: attack matrix check passes', () => {
  assert.equal(checkFor('attack-matrix').pass, true);
});

test('SELF 13: sha256 kat check passes', () => {
  assert.equal(checkFor('sha256-kat').pass, true);
});

test('SELF 14: csv escape check passes', () => {
  assert.equal(checkFor('csv-escape').pass, true);
});

test('SELF 15: tamper check passes', () => {
  assert.equal(checkFor('tamper').pass, true);
});

test('SELF 16: digest stability check passes', () => {
  assert.equal(checkFor('digest-stability').pass, true);
});

test('SELF 17: bookmark check passes', () => {
  assert.equal(checkFor('bookmark').pass, true);
});

test('SELF 18: velocity window check passes', () => {
  assert.equal(checkFor('velocity-window').pass, true);
});

test('SELF 19: canonical json check passes', () => {
  assert.equal(checkFor('canonical-json').pass, true);
});

test('SELF 20: export formats check passes', () => {
  assert.equal(checkFor('export-formats').pass, true);
});

test('SELF 21: every required proof id is present in the battery', () => {
  const ids = result.checks.map((c) => c.id);
  for (const required of ['conservation', 'idempotency', 'daily-cap', 'monotonicity', 'csv-escape', 'tamper', 'sha256-kat']) {
    assert.ok(ids.includes(required), 'missing self test ' + required);
  }
});
