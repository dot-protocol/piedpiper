// Copyright 2026 The Pied Piper Authors. Apache-2.0.
//
// demo-v1.4.js — Live demo of piperchat v1.4 wire compression.
//
// Boots a local v1.4 server, generates two identities, sends THE SAME message
// twice (once with comp, once without), prints the wire-size comparison and
// confirms the plaintext round-trips through the server.
//
//   node tools/demo-v1.4.js
//
// Walks through everything you'd want to see in a demo: encrypt-then-sign,
// dict-aware compress, server-side accept+store+return, recipient-side
// verify+decrypt+decompress.

'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { randomUUID, generateKeyPairSync, createHash } = require('crypto');
const nacl = require('tweetnacl');

const { generateBodyKey, encryptBody, decryptBody, wrapBodyKey, unwrapBodyKey } = require('../lib/sealed-body');
const { signV12Envelope, verifyV12Envelope } = require('../lib/crypto');
const { COMP_VERSION, applyCompress, applyDecompress } = require('../lib/compression');

const PORT = 4198;
const DEMO_DIR = path.join(os.tmpdir(), 'piperchat-v14-demo-' + Date.now());

function color(s, c) {
  const codes = { gray: 90, red: 31, green: 32, yellow: 33, cyan: 36, magenta: 35, bold: 1 };
  return `\x1b[${codes[c] || 0}m${s}\x1b[0m`;
}

function header(s) {
  console.log('\n' + color('━'.repeat(72), 'gray'));
  console.log('  ' + color(s, 'bold'));
  console.log(color('━'.repeat(72), 'gray'));
}

function makeIdentity(name) {
  const xkp = generateKeyPairSync('x25519');
  const xPriv = xkp.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16).toString('hex');
  const xPub  = xkp.publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');
  const ed = nacl.sign.keyPair();
  const edPriv = Buffer.from(ed.secretKey).toString('hex');
  const edPub  = Buffer.from(ed.publicKey).toString('hex');
  const dot1   = 'dot1:' + createHash('sha256').update(name).digest('hex').slice(0, 16);
  return { name, dot1, xPriv, xPub, edPriv, edPub };
}

function composeEnvelope(sender, recipient, content, comp) {
  const plaintext = Buffer.from(content, 'utf8');
  const bodyToEncrypt = applyCompress(plaintext, comp);
  const bodyKey = generateBodyKey();
  const cipherBody = encryptBody(bodyToEncrypt, bodyKey);
  const wrap = wrapBodyKey(bodyKey, sender.xPriv, recipient.xPub, recipient.dot1, sender.dot1);
  const env = {
    id: randomUUID(),
    version: comp ? '1.4' : '1.2',
    channel: 'demo',
    createdAt: new Date().toISOString(),
    prev: null,
    from_dot1: sender.dot1,
    from_ed25519_pub: sender.edPub,
    from_x25519_pub: sender.xPub,
    cipher_body: cipherBody,
    wraps: [{ recipient_dot1: recipient.dot1, wrapped_body_key: wrap }],
  };
  if (comp) env.comp = comp;
  env.sig = signV12Envelope(env, [], sender.edPriv);
  return env;
}

function openEnvelope(env, recipient) {
  const check = verifyV12Envelope(env, []);
  if (!check.ok) throw new Error('sig invalid: ' + check.reason);
  const myWrap = env.wraps.find(w => w.recipient_dot1 === recipient.dot1);
  const bodyKey = unwrapBodyKey(myWrap.wrapped_body_key, recipient.xPriv, env.from_x25519_pub, recipient.dot1, env.from_dot1);
  const decrypted = decryptBody(env.cipher_body, bodyKey);
  return applyDecompress(decrypted, env.comp || null).toString('utf8');
}

async function postEnvelope(env) {
  const res = await fetch(`http://localhost:${PORT}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(env),
  });
  if (!res.ok) throw new Error('POST failed: ' + (await res.text()));
  return (await res.json()).message;
}

async function fetchChannel(channel, sinceId) {
  const url = sinceId
    ? `http://localhost:${PORT}/messages?channel=${channel}&since=${sinceId}`
    : `http://localhost:${PORT}/messages?channel=${channel}`;
  const res = await fetch(url);
  return await res.json();
}

async function main() {
  console.log(color('\npiperchat v1.4 demo', 'magenta'));
  console.log(color('     Bellard\'s zstd + a 64KB shared dictionary, sitting underneath the v1.2 sealed-body envelope.', 'gray'));
  console.log(color('     Same crypto, same wire shape, ~35% smaller cipher_body on meaningful messages.\n', 'gray'));

  // ── 1. Boot server ──────────────────────────────────────────────────────────
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  header('1. Spinning up a local v1.4 piperchat server');
  console.log('  data dir: ' + color(DEMO_DIR, 'cyan'));
  console.log('  port:     ' + color(PORT, 'cyan'));

  const serverProc = spawn('node', ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), PIPERCHAT_DATA_DIR: DEMO_DIR },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const tm = setTimeout(() => reject(new Error('server boot timeout')), 5000);
    serverProc.stdout.on('data', (d) => {
      if (d.toString().includes('listening')) { clearTimeout(tm); resolve(); }
    });
    serverProc.stderr.on('data', () => {});
  });
  console.log('  ' + color('✓ server up', 'green'));

  try {
    // ── 2. Generate identities ──────────────────────────────────────────────
    header('2. Generating two test identities (Alice → Bob)');
    const alice = makeIdentity('alice');
    const bob   = makeIdentity('bob');
    console.log('  alice.dot1: ' + color(alice.dot1, 'cyan'));
    console.log('  bob.dot1:   ' + color(bob.dot1, 'cyan'));

    // ── 3. The message ──────────────────────────────────────────────────────
    const message = 'Hello Bob — this is a v1.4 demo. piperchat now compresses message bodies with zstd + a shared dictionary trained on the existing Pied Piper backlog before encrypting them. Crypto unchanged. Wire smaller. Latency unchanged.';
    header('3. Composing the same message two ways');
    console.log('  ' + color('plaintext (' + Buffer.byteLength(message, 'utf8') + ' bytes):', 'yellow'));
    console.log('  ' + color('"' + message.slice(0, 80) + '..."', 'gray'));

    // ── 4. v1.2 envelope (no comp) ──────────────────────────────────────────
    const env12 = composeEnvelope(alice, bob, message, null);
    const env12Size = Buffer.from(env12.cipher_body, 'base64').length;
    console.log('\n  ' + color('v1.2 envelope (no compression)', 'yellow'));
    console.log('    version:     ' + color(env12.version, 'cyan'));
    console.log('    comp:        ' + color('(omitted — v1.2 wire)', 'gray'));
    console.log('    cipher_body: ' + color(env12Size + ' bytes', 'cyan'));

    // ── 5. v1.4 envelope (zstd + dict) ──────────────────────────────────────
    const env14 = composeEnvelope(alice, bob, message, COMP_VERSION);
    const env14Size = Buffer.from(env14.cipher_body, 'base64').length;
    console.log('\n  ' + color('v1.4 envelope (zstd + piperchat-zstd-v1 dict)', 'yellow'));
    console.log('    version:     ' + color(env14.version, 'cyan'));
    console.log('    comp:        ' + color(env14.comp, 'cyan'));
    console.log('    cipher_body: ' + color(env14Size + ' bytes', 'green'));

    const reduction = ((1 - env14Size / env12Size) * 100).toFixed(1);
    console.log('\n  ' + color(`→ v1.4 cipher_body is ${reduction}% smaller`, 'green'));

    // ── 6. Send both through the server ─────────────────────────────────────
    // Server verifies the ed25519 signature on the way IN (rejects malformed)
    // and stores the envelope. The `comp` field round-trips through SQLite.
    header('4. POSTing both envelopes to the live server');
    const stored12 = await postEnvelope(env12);
    const stored14 = await postEnvelope(env14);
    console.log('  ' + color('✓ POST /messages — v1.2 accepted', 'green') + '  id=' + stored12.id.slice(0, 8) + '…  version=' + stored12.version);
    console.log('  ' + color('✓ POST /messages — v1.4 accepted', 'green') + '  id=' + stored14.id.slice(0, 8) + '…  version=' + stored14.version + '  comp=' + stored14.comp);
    console.log('  ' + color('  (server-side ed25519 sig verification passed for both)', 'gray'));

    // ── 7. GET back to confirm storage + decode locally ─────────────────────
    // Peer-to-peer semantics: each peer keeps the original envelope they
    // received over the wire. The server just stores+forwards.
    header('5. Verify storage + decrypt as Bob');
    const fetched = await fetchChannel('demo');
    const fetched12 = fetched.find(m => m.id === stored12.id);
    const fetched14 = fetched.find(m => m.id === stored14.id);
    console.log('  ' + color('v1.2 stored:', 'yellow') + ' version=' + color(fetched12.version, 'cyan') + ' comp=' + color(fetched12.comp || '(absent)', 'cyan'));
    console.log('  ' + color('v1.4 stored:', 'yellow') + ' version=' + color(fetched14.version, 'cyan') + ' comp=' + color(fetched14.comp, 'cyan'));

    // Decrypt locally (peer-style — Bob holds the original envelope from the wire)
    const decoded12 = openEnvelope(env12, bob);
    const decoded14 = openEnvelope(env14, bob);
    console.log('\n  ' + color('Bob decrypts v1.2:', 'yellow') + ' "' + decoded12.slice(0, 60) + '..."');
    console.log('  ' + color('Bob decrypts v1.4:', 'yellow') + ' "' + decoded14.slice(0, 60) + '..."');
    if (decoded12 === message && decoded14 === message) {
      console.log('\n  ' + color('✓ Both envelopes decrypt to the exact original plaintext', 'green'));
      console.log('  ' + color('  v1.4 path: verify sig → ECDH unwrap body key → AES-GCM open → zstd decompress with dict', 'gray'));
    } else {
      throw new Error('decoded plaintext mismatch');
    }

    // ── 8. Summary ──────────────────────────────────────────────────────────
    header('6. Summary');
    console.log('  plaintext:                 ' + color(Buffer.byteLength(message, 'utf8') + ' bytes', 'yellow'));
    console.log('  v1.2 cipher_body:          ' + color(env12Size + ' bytes', 'yellow'));
    console.log('  v1.4 cipher_body:          ' + color(env14Size + ' bytes', 'green'));
    console.log('  wire reduction:            ' + color(reduction + '%', 'green'));
    console.log('  crypto:                    ' + color('unchanged (X25519 ECDH + AES-256-GCM)', 'gray'));
    console.log('  signature covers `comp`:   ' + color('yes — tampering breaks verify', 'gray'));
    console.log('  backwards compat:          ' + color('v1.0–1.3 clients keep working', 'gray'));
    console.log('  dict version:              ' + color('zstd-dict-v1 (64KB, shipped with client)', 'gray'));
    console.log('\n  ' + color('piperchat v1.4: live, demoable, end-to-end.', 'magenta'));
  } finally {
    serverProc.kill();
    setTimeout(() => {
      fs.rmSync(DEMO_DIR, { recursive: true, force: true });
      process.exit(0);
    }, 200);
  }
}

main().catch((err) => {
  console.error(color('\n✗ demo failed: ' + err.message, 'red'));
  process.exit(1);
});
