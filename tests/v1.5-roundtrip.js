// Copyright 2026 The Pied Piper Authors. Apache-2.0.
//
// tests/v1.5-roundtrip.js
//
// End-to-end v1.5 wire test. v1.5 adds three optional signed-when-present
// fields to the v1.2/v1.4 envelope:
//   - in_reply_to: id of the message this envelope replies to (string)
//   - reaction:    { target_id, emoji } — a reaction to another message
//   - read_ack:    id of the message this envelope acknowledges as read
//
// Wire shape, crypto, and v1.2/v1.4 backwards compat are unchanged. The
// canonical signing bytes include the new fields ONLY when present, so an
// older envelope produces byte-identical canonical output.

'use strict';

const { randomUUID, generateKeyPairSync } = require('crypto');
const nacl = require('tweetnacl');
const {
  generateBodyKey, encryptBody, decryptBody,
  wrapBodyKey, unwrapBodyKey,
} = require('../lib/sealed-body');
const {
  isV12Envelope, signV12Envelope, verifyV12Envelope,
} = require('../lib/crypto');

// ── helpers (mirrors v1.4 test) ───────────────────────────────────────────────

let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { console.log('  PASS  ' + label); passed++; }
  else { console.log('  FAIL  ' + label); failed++; }
}

function makeIdentity() {
  const xkp = generateKeyPairSync('x25519');
  const xPriv = xkp.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16).toString('hex');
  const xPub  = xkp.publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const ed = nacl.sign.keyPair();
  const edPriv = Buffer.from(ed.secretKey).toString('hex');
  const edPub  = Buffer.from(ed.publicKey).toString('hex');
  const dot1   = 'dot1:' + Buffer.from(ed.publicKey).toString('hex').slice(0, 16);
  return { dot1, xPriv, xPub, edPriv, edPub };
}

function envelope(opts) {
  const sender    = opts.sender;
  const recipient = opts.recipient;
  const content   = opts.content || 'hello';
  const plaintext = Buffer.from(content, 'utf8');
  const bodyKey   = generateBodyKey();
  const cipherBody = encryptBody(plaintext, bodyKey);
  const wrap = wrapBodyKey(bodyKey, sender.xPriv, recipient.xPub, recipient.dot1, sender.dot1);
  const env = {
    id:               randomUUID(),
    version:          opts.version || '1.5',
    channel:          'main',
    createdAt:        new Date().toISOString(),
    prev:             null,
    from_dot1:        sender.dot1,
    from_ed25519_pub: sender.edPub,
    from_x25519_pub:  sender.xPub,
    cipher_body:      cipherBody,
    wraps:            [{ recipient_dot1: recipient.dot1, wrapped_body_key: wrap }],
  };
  if (opts.in_reply_to) env.in_reply_to = opts.in_reply_to;
  if (opts.reaction)    env.reaction    = opts.reaction;
  if (opts.read_ack)    env.read_ack    = opts.read_ack;
  if (opts.comp)        env.comp        = opts.comp;
  env.sig = signV12Envelope(env, [], sender.edPriv);
  return env;
}

// ── tests ─────────────────────────────────────────────────────────────────────

console.log('\n═══ Test 1: v1.5 envelope with in_reply_to round-trips ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob, content: 'reply body',
                         version: '1.5', in_reply_to: 'msg-id-12345' });
  ok(env.version === '1.5', 'version is 1.5');
  ok(env.in_reply_to === 'msg-id-12345', 'in_reply_to set on envelope');
  ok(isV12Envelope(env), 'isV12Envelope accepts v1.5 shape');
  const v = verifyV12Envelope(env, []);
  ok(v.ok, 'signature verifies (' + (v.ok ? 'ok' : v.reason) + ')');
}

console.log('\n═══ Test 2: v1.5 envelope with reaction round-trips ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob, content: '👍',
                         version: '1.5',
                         reaction: { target_id: 'target-abc', emoji: '👍' } });
  ok(env.reaction && env.reaction.emoji === '👍', 'reaction emoji set');
  ok(env.reaction.target_id === 'target-abc', 'reaction target set');
  const v = verifyV12Envelope(env, []);
  ok(v.ok, 'signature verifies');
}

console.log('\n═══ Test 3: v1.5 envelope with read_ack round-trips ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob, content: '',
                         version: '1.5', read_ack: 'read-target-xyz' });
  ok(env.read_ack === 'read-target-xyz', 'read_ack set');
  const v = verifyV12Envelope(env, []);
  ok(v.ok, 'signature verifies');
}

console.log('\n═══ Test 4: tampering with in_reply_to invalidates signature ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob,
                         version: '1.5', in_reply_to: 'original' });
  env.in_reply_to = 'tampered';
  const v = verifyV12Envelope(env, []);
  ok(!v.ok, 'tampered in_reply_to is rejected');
}

console.log('\n═══ Test 5: tampering with reaction.emoji invalidates signature ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob, content: '👍',
                         version: '1.5',
                         reaction: { target_id: 'tgt', emoji: '👍' } });
  env.reaction.emoji = '😈';
  const v = verifyV12Envelope(env, []);
  ok(!v.ok, 'tampered reaction emoji is rejected');
}

console.log('\n═══ Test 6: tampering with read_ack invalidates signature ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob,
                         version: '1.5', read_ack: 'original-target' });
  env.read_ack = 'tampered-target';
  const v = verifyV12Envelope(env, []);
  ok(!v.ok, 'tampered read_ack is rejected');
}

console.log('\n═══ Test 7: v1.5 fields can stack (in_reply_to + reaction + read_ack) ═══');
{
  const alice = makeIdentity(), bob = makeIdentity();
  const env = envelope({ sender: alice, recipient: bob, content: '👍',
                         version: '1.5',
                         in_reply_to: 'a', reaction: { target_id: 'b', emoji: '🎉' }, read_ack: 'c' });
  const v = verifyV12Envelope(env, []);
  ok(v.ok, 'envelope with all three v1.5 fields verifies');
}

console.log('\n═══ Test 8: v1.4 envelopes without v1.5 fields produce identical canonical bytes ═══');
{
  const { v12CanonicalBytes } = require('../lib/crypto');
  const alice = makeIdentity(), bob = makeIdentity();
  // Build a v1.4 envelope WITHOUT in_reply_to/reaction/read_ack.
  const envA = envelope({ sender: alice, recipient: bob, version: '1.4', comp: 'zstd-dict-v1' });
  // Strip the v1.5 marker (none was set anyway) and compute canonical bytes.
  const bytesA = v12CanonicalBytes(envA, []);
  // Build a v1.5-shape envelope that has NO v1.5 fields set.
  const envB = envelope({ sender: alice, recipient: bob, version: '1.4', comp: 'zstd-dict-v1' });
  const bytesB = v12CanonicalBytes(envB, []);
  // Different ids/createdAt, so we just check the v1.5 optional fields aren't sneaking in.
  const json = bytesA.toString('utf8');
  ok(!json.includes('in_reply_to'), 'canonical bytes omit in_reply_to when absent');
  ok(!json.includes('reaction'),    'canonical bytes omit reaction when absent');
  ok(!json.includes('read_ack'),    'canonical bytes omit read_ack when absent');
  ok(bytesA.length === bytesB.length, 'shape is consistent for v1.4-without-v1.5 fields');
}

console.log('\n═══════════════════════════════════════════');
console.log(`  ${passed} passed, ${failed} failed`);
console.log('═══════════════════════════════════════════');
process.exit(failed === 0 ? 0 : 1);
