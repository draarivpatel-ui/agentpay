import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { sha256Hex, sha256Bytes } from '../js/sha256.js';

const ref = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

// --- FIPS 180-4 known answer vectors ---

test('SHA256 01: empty string matches the FIPS vector', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('SHA256 02: abc matches the FIPS vector', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA256 03: 56 byte FIPS multi block vector', () => {
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
});

test('SHA256 04: quick brown fox vector', () => {
  assert.equal(sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
});

test('SHA256 05: quick brown cog differs in every way', () => {
  assert.equal(sha256Hex('The quick brown fox jumps over the lazy cog'),
    'e4c4d8f3bf76b692de791a173e05321150f7a345b46484fe427f6acc7ecc81be');
});

test('SHA256 06: one million a vector', () => {
  assert.equal(sha256Hex('a'.repeat(1000000)),
    'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});

// --- Padding boundary lengths (the 55/56/64 byte edges that break naive impls) ---

test('SHA256 07: 55 byte message, last single block padding', () => {
  assert.equal(sha256Hex('a'.repeat(55)), '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318');
});

test('SHA256 08: 56 byte message forces a second block', () => {
  assert.equal(sha256Hex('a'.repeat(56)), 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a');
});

test('SHA256 09: 57 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(57)), 'f13b2d724659eb3bf47f2dd6af1accc87b81f09f59f2b75e5c0bed6589dfe8c6');
});

test('SHA256 10: 63 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(63)), '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34');
});

test('SHA256 11: exactly one block, 64 bytes', () => {
  assert.equal(sha256Hex('a'.repeat(64)), 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb');
});

test('SHA256 12: 65 byte message, two full blocks plus remainder', () => {
  assert.equal(sha256Hex('a'.repeat(65)), '635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0');
});

test('SHA256 13: 111 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(111)), '6374f73208854473827f6f6a3f43b1f53eaa3b82c21c1a6d69a2110b2a79baad');
});

test('SHA256 14: 112 byte message, second boundary', () => {
  assert.equal(sha256Hex('a'.repeat(112)), 'f54353008a2553262ecdc4a34749563ba0950e8b0fc8652780b0a614b99683c1');
});

test('SHA256 15: 113 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(113)), 'ba02731ae695aae5cd49b49d84330b63995733eb22102aca755f0179b1e0e20f');
});

test('SHA256 16: 127 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(127)), 'c57e9278af78fa3cab38667bef4ce29d783787a2f731d4e12200270f0c32320a');
});

test('SHA256 17: exactly two blocks, 128 bytes', () => {
  assert.equal(sha256Hex('a'.repeat(128)), '6836cf13bac400e9105071cd6af47084dfacad4e5e302c94bfed24e013afb73e');
});

test('SHA256 18: 129 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(129)), 'c12cb024a2e5551cca0e08fce8f1c5e314555cc3fef6329ee994a3db752166ae');
});

test('SHA256 19: 1000 byte message', () => {
  assert.equal(sha256Hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
});

// --- UTF-8 encoding correctness ---

test('SHA256 20: multibyte UTF-8 input cafe', () => {
  assert.equal(sha256Hex('café'), '850f7dc43910ff890f8879c0ed26fe697c93a067ad93a7d50f466a7028a9bf4e');
});

test('SHA256 21: multibyte UTF-8 input, Japanese text', () => {
  assert.equal(sha256Hex('こんにちは'), '125aeadf27b0459b8760c13a3d80912dfa8a81a68261906f60d87f4a0268646c');
});

test('SHA256 22: mixed ascii and multibyte, differential against node', () => {
  const s = 'charge k-42, café au lait, 日本語, $1,234.56';
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 23: astral plane character pair encodes as surrogate pair', () => {
  const s = 'code point 1D11E: 𝄞';
  assert.equal(sha256Hex(s), ref(s));
});

// --- Differential sweep against node:crypto ---

test('SHA256 24: differential, every digit string 0 to 99 concatenated', () => {
  const s = Array.from({ length: 100 }, (_, i) => String(i)).join(',');
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 25: differential, JSON report fragment', () => {
  const s = '{"policy":"zero-drain","attempts":73,"cents":615000}';
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 26: differential, csv row with commas and quotes', () => {
  const s = 'seq,clock,merchant,"say ""hi""",decision';
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 27: differential, newline heavy markdown', () => {
  const s = '# Title\n\n| a | b |\n| --- | --- |\n'.repeat(40);
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 28: differential, 255 byte block aligned buffer', () => {
  const s = String.fromCharCode(...Array.from({ length: 255 }, (_, i) => i % 128));
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 29: differential, 500 byte binary range', () => {
  const s = String.fromCharCode(...Array.from({ length: 500 }, (_, i) => i % 256));
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 30: differential, long repeated hex seed', () => {
  const s = '0123456789abcdef'.repeat(200);
  assert.equal(sha256Hex(s), ref(s));
});

test('SHA256 31: differential, single space', () => {
  assert.equal(sha256Hex(' '), ref(' '));
});

test('SHA256 32: differential, single newline', () => {
  assert.equal(sha256Hex('\n'), ref('\n'));
});

test('SHA256 33: differential, tab and control characters', () => {
  assert.equal(sha256Hex('\t\r\n\x00\x1f'), ref('\t\r\n\x00\x1f'));
});

// --- Output shape and behavior ---

test('SHA256 34: output is 64 lowercase hex characters', () => {
  assert.match(sha256Hex('anything'), /^[0-9a-f]{64}$/);
});

test('SHA256 35: deterministic across 5 repeated calls', () => {
  const first = sha256Hex('repeat me');
  for (let i = 0; i < 5; i++) assert.equal(sha256Hex('repeat me'), first);
});

test('SHA256 36: different inputs give different digests', () => {
  assert.notEqual(sha256Hex('input-a'), sha256Hex('input-b'));
});

test('SHA256 37: sha256Bytes returns a 32 byte Uint8Array', () => {
  const out = sha256Bytes(new Uint8Array([97, 98, 99]));
  assert.ok(out instanceof Uint8Array);
  assert.equal(out.length, 32);
});

test('SHA256 38: sha256Bytes of abc matches hex of abc', () => {
  const out = sha256Bytes(new TextEncoder().encode('abc'));
  const hex = Array.from(out).map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(hex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA256 39: sha256Hex accepts a Uint8Array directly', () => {
  assert.equal(sha256Hex(new Uint8Array([97, 98, 99])),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA256 40: sha256Bytes rejects a plain array', () => {
  assert.throws(() => sha256Bytes([1, 2, 3]), TypeError);
});

test('SHA256 41: sha256Bytes rejects a string', () => {
  assert.throws(() => sha256Bytes('abc'), TypeError);
});

test('SHA256 42: sha256Bytes rejects null', () => {
  assert.throws(() => sha256Bytes(null), TypeError);
});

test('SHA256 43: avalanche, one bit difference changes roughly half the digest', () => {
  const a = sha256Hex('salt value 0');
  const b = sha256Hex('salt value 1');
  let diff = 0;
  for (let i = 0; i < 64; i++) if (a[i] !== b[i]) diff += 1;
  assert.ok(diff > 20, 'expected strong avalanche, got ' + diff + ' differing hex chars');
});
