// Copyright 2026 The Pied Piper Authors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// v1.4-roundtrip.js — End-to-end v1.4 zstd-with-dict round-trip test.
//
// Verifies the full pipeline: compress → encrypt → sign → verify → decrypt
// → decompress, including backwards-compat with v1.2 envelopes (no comp field).
//
// Run with: node tests/v1.4-roundtrip.js

const { randomUUID, generateKeyPairSync } = require('crypto');
const nacl = require('tweetnacl');
const {
  generateBodyKey, encryptBody, decryptBody,
  wrapBodyKey, unwrapBodyKey,
} = require('../lib/sealed-body');
const {
  isV12Envelope, signV12Envelope, verifyV12Envelope,
} = require('../lib/crypto');
const {
  COMP_VERSION, applyCompress, applyDecompress,
} = require('../lib/compression');

let passed = 0;
let failed = 0;

function pass(label) { console.log(`  PASS  ${label}`); passed++; }
function fail(label, reason) { console.error(`  FAIL  ${label}: ${reason}`); failed++; }
function assert(c, label) { if (c) pass(label); else fail(label, 'assertion failed'); }

// ── identity helpers (lifted from v1.2-roundtrip.js) ─────────────────────────

function makeX25519Pair() {
  const kp = generateKeyPairSync('x25519');
  const privRaw = kp.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16);
  const pubRaw  = kp.publicKey.export({ type: 'spki', format: 'der' }).subarray(12);
  return { privHex: privRaw.toString('hex'), pubHex: pubRaw.toString('hex') };
}

function makeEd25519Pair() {
  const kp = nacl.sign.keyPair();
  return {
    privHex: Buffer.from(kp.secretKey).toString('hex'),
    pubHex:  Buffer.from(kp.publicKey).toString('hex'),
  };
}

function makeDot1(seed) {
  const h = require('crypto').createHash('sha256').update(seed).digest('hex');
  return 'dot1:' + h.slice(0, 16);
}

// ── compose v1.4 envelope: compress → encrypt → sign ─────────────────────────

function composeV14Envelope(sender, recipients, content, opts) {
  const o = opts || {};
  // Distinguish "comp not specified" (default to v1.4) from "comp explicitly null" (force v1.2)
  const comp = Object.prototype.hasOwnProperty.call(o, 'comp') ? o.comp : COMP_VERSION;

  const plaintextBytes = Buffer.from(content, 'utf8');
  const bodyToEncrypt  = applyCompress(plaintextBytes, comp);

  const bodyKey    = generateBodyKey();
  const cipherBody = encryptBody(bodyToEncrypt, bodyKey);

  const wraps = recipients.map(r => ({
    recipient_dot1:   r.dot1,
    wrapped_body_key: wrapBodyKey(bodyKey, sender.x25519.privHex, r.x25519.pubHex, r.dot1, sender.dot1),
  }));

  const envelope = {
    id:               randomUUID(),
    version:          comp ? '1.4' : '1.2',
    channel:          'test',
    createdAt:        new Date().toISOString(),
    prev:             null,
    from_dot1:        sender.dot1,
    from_ed25519_pub: sender.ed25519.pubHex,
    from_x25519_pub:  sender.x25519.pubHex,
    cipher_body:      cipherBody,
    wraps,
  };
  if (comp) envelope.comp = comp;
  envelope.sig = signV12Envelope(envelope, [], sender.ed25519.privHex);
  return envelope;
}

// ── open v1.4 envelope: verify → decrypt → decompress ────────────────────────

function openV14Envelope(envelope, recipient) {
  const check = verifyV12Envelope(envelope, []);
  if (!check.ok) throw new Error(`sig invalid: ${check.reason}`);

  const myWrap = envelope.wraps.find(w => w.recipient_dot1 === recipient.dot1);
  if (!myWrap) return null;

  const bodyKey  = unwrapBodyKey(
    myWrap.wrapped_body_key,
    recipient.x25519.privHex,
    envelope.from_x25519_pub,
    recipient.dot1,
    envelope.from_dot1,
  );
  const decryptedBytes = decryptBody(envelope.cipher_body, bodyKey);
  const plaintextBytes = applyDecompress(decryptedBytes, envelope.comp || null);
  return plaintextBytes.toString('utf8');
}

// ── identities ───────────────────────────────────────────────────────────────

const A = {
  dot1:    makeDot1('alice'),
  ed25519: makeEd25519Pair(),
  x25519:  makeX25519Pair(),
};
const B = {
  dot1:    makeDot1('bob'),
  ed25519: makeEd25519Pair(),
  x25519:  makeX25519Pair(),
};

// ── tests ────────────────────────────────────────────────────────────────────

console.log('═══ Test 1: v1.4 round-trip (Alice → Bob, compressed) ═══');
{
  const content = 'Hello Bob! This is a v1.4 compressed message with the shared dictionary trained on Pied Piper chat traffic.';
  const env = composeV14Envelope(A, [B], content);
  assert(env.version === '1.4', 'envelope version is 1.4');
  assert(env.comp === COMP_VERSION, 'comp field is zstd-dict-v1');
  assert(isV12Envelope(env), 'envelope passes isV12Envelope shape check (accepts v1.4)');

  const opened = openV14Envelope(env, B);
  assert(opened === content, 'plaintext round-trip exact match');

  console.log(`  [info] plaintext ${content.length}B → cipher_body ${Buffer.from(env.cipher_body, 'base64').length}B`);
}

console.log('\n═══ Test 2: v1.2 backwards-compat (no comp field) ═══');
{
  const content = 'Hello Bob! Same crypto path, no compression — should be byte-identical to v1.2.';
  const env = composeV14Envelope(A, [B], content, { comp: null });
  assert(env.version === '1.2', 'envelope version stays 1.2 when comp is null');
  assert(env.comp === undefined, 'comp field is absent');
  assert(isV12Envelope(env), 'envelope passes isV12Envelope shape check');

  const opened = openV14Envelope(env, B);
  assert(opened === content, 'v1.2 round-trip still works through v1.4 code paths');
}

console.log('\n═══ Test 3: comp is signed — tampering with comp breaks signature ═══');
{
  const content = 'comp must be authenticated';
  const env = composeV14Envelope(A, [B], content);
  // Try to strip comp to downgrade
  const tampered = { ...env, comp: undefined };
  delete tampered.comp;
  const check = verifyV12Envelope(tampered, []);
  assert(!check.ok, 'stripping comp field invalidates signature');
}

console.log('\n═══ Test 4: comp tampering — changing comp value breaks signature ═══');
{
  const content = 'comp value must be authenticated, not just presence';
  const env = composeV14Envelope(A, [B], content);
  const tampered = { ...env, comp: 'zstd-raw' };
  const check = verifyV12Envelope(tampered, []);
  assert(!check.ok, 'changing comp value invalidates signature');
}

console.log('\n═══ Test 5: wire-size reduction on representative messages ═══');
{
  // NOTE: very short messages (<30B raw) don't compress — zstd frame
  // overhead exceeds the gain. This is by design. Real piperchat traffic
  // skews longer because each message carries context, mentions, links.
  // We measure gain on messages ≥50B (the regime where compression matters)
  // and report short-message bloat as informational.
  const short = ['hello', 'lol same', 'meeting in 10'];
  const meaningful = [
    "let's ship the v1.4 zstd compression today, the dict trained on the existing backlog gives us ~50% wire reduction",
    'Per CLAUDE.md, every Claude Code session reads CHANGELOG.md first, queries Oracle, then loads state.md before responding to the user message.',
    'Track-B Python bit-mixer plateaued at 31.16 MB on enwik8 (-14.57% vs gzip). NNCP fork is the Phase 2 move toward the 14.92 MB Hutter record.',
    'piperchat v1.4 ships zstd compression with a shared dictionary trained offline on the existing Pied Piper backlog. Compress-then-encrypt preserves AEAD. Target: ~50% wire reduction on typical chat traffic.',
    'The per-thread dictionaries are the v1.5 move — each thread gets its own dict trained on accumulated history. Two peers maintain identical predictor state. The protocol literally learns the vocabulary of a friendship.',
  ];
  function totalSizes(messages) {
    let raw = 0, v12 = 0, v14 = 0;
    for (const m of messages) {
      const e12 = composeV14Envelope(A, [B], m, { comp: null });
      const e14 = composeV14Envelope(A, [B], m, { comp: COMP_VERSION });
      raw += Buffer.byteLength(m, 'utf8');
      v12 += Buffer.from(e12.cipher_body, 'base64').length;
      v14 += Buffer.from(e14.cipher_body, 'base64').length;
    }
    return { raw, v12, v14, reduction: (1 - v14 / v12) * 100 };
  }
  const s = totalSizes(short);
  const m = totalSizes(meaningful);
  console.log(`  [info] short (<30B raw) n=${short.length}: raw=${s.raw}B v1.2=${s.v12}B v1.4=${s.v14}B (reduction ${s.reduction.toFixed(1)}%, expected ~0% or worse)`);
  console.log(`  [info] meaningful (≥100B raw) n=${meaningful.length}: raw=${m.raw}B v1.2=${m.v12}B v1.4=${m.v14}B (reduction ${m.reduction.toFixed(1)}%)`);
  assert(m.reduction > 20, `meaningful-msg cipher_body reduction ${m.reduction.toFixed(1)}% > 20%`);
}

console.log('\n═══ Test 6: v1.4 sender → v1.2 receiver (degraded — sender omits comp) ═══');
{
  // Simulates the capability handshake: sender knows recipient is on v1.2, so omits comp.
  const content = 'Sending plaintext because Bob is on v1.2.';
  const env = composeV14Envelope(A, [B], content, { comp: null });
  assert(env.version === '1.2', 'envelope is v1.2 wire');
  // A v1.2-only receiver would not have applyDecompress; we simulate by calling
  // the legacy direct decryption.
  const myWrap = env.wraps.find(w => w.recipient_dot1 === B.dot1);
  const bodyKey = unwrapBodyKey(myWrap.wrapped_body_key, B.x25519.privHex, env.from_x25519_pub, B.dot1, env.from_dot1);
  const plaintext = decryptBody(env.cipher_body, bodyKey).toString('utf8');
  assert(plaintext === content, 'v1.2 receiver can still decrypt v1.4-without-comp');
}

// ── summary ──────────────────────────────────────────────────────────────────

console.log('\n═══════════════════════════════════════════');
console.log(`  ${passed} passed, ${failed} failed`);
console.log('═══════════════════════════════════════════');
process.exit(failed === 0 ? 0 : 1);
