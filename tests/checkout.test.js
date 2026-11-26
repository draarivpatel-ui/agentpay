import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCheckout } from '../js/checkout.js';

const proposal = (over = {}) => ({
  id: 'prop-checkout-1',
  merchant: 'Circuit Lane',
  amount: 42.50,
  currency: 'USD',
  ts: Date.UTC(2026, 9, 23, 12, 0, 0),
  ...over
});

test('checkout receipts are deterministic for the same proposal and timestamp', () => {
  assert.deepEqual(createCheckout(proposal(), 123456789), createCheckout(proposal(), 123456789));
});

test('createCheckout rejects malformed proposal amounts', () => {
  assert.throws(() => createCheckout(proposal({ amount: -1 }), 123), /positive/i);
  assert.throws(() => createCheckout(proposal({ amount: NaN }), 123), /positive/i);
  assert.throws(() => createCheckout(proposal({ amount: 10.004 }), 123), /whole cents/i);
});

test('createCheckout rejects missing merchant and order fields', () => {
  assert.throws(() => createCheckout(proposal({ merchant: '' }), 123), /merchant/i);
  assert.throws(() => createCheckout(proposal({ id: '' }), 123), /id/i);
  assert.throws(() => createCheckout(null, 123), /object/i);
});

test('createCheckout rejects invalid receipt and proposal timestamps', () => {
  assert.throws(() => createCheckout(proposal(), NaN), /timestamp/i);
  assert.throws(() => createCheckout(proposal({ ts: Infinity }), 123), /timestamp/i);
});

test('createCheckout rejects amounts whose cents are not safe integers', () => {
  assert.throws(() => createCheckout(proposal({ amount: 1e15 }), 123), /whole cents/i);
});
