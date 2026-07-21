// Copyright 2026 The Pied Piper Authors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

'use strict';

// identity.js — load-or-create a Pied Piper agent identity for the MCP server.
//
// Keypair generation mirrors the exact conventions used by the repo's own
// v1.2/v1.5 round-trip tests (tests/v1.2-roundtrip.js, tests/v1.5-roundtrip.js):
//   - Ed25519 via tweetnacl (nacl.sign.keyPair()), 128-hex priv (seed+pub), 64-hex pub.
//   - X25519 via Node's built-in crypto.generateKeyPairSync('x25519'), raw bytes
//     extracted from the DER encoding (see lib/sealed-body.js header comment).
//   - dot1 derived as sha256(ed25519_pub_hex).slice(0,16), the same "hash of the
//     identity pubkey" pattern used by protocol/'s mathpost reference (addr =
//     sha256(leaf_pub_bytes)) and by the root test suite's makeDot1() helper.
//
// No new runtime dependency: `tweetnacl` is already a root dependency, resolved
// from mcp/ via Node's normal node_modules walk-up (this file requires it the
// same way ../client.js does).

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { createHash, generateKeyPairSync } = require('crypto');
const nacl = require('tweetnacl');

/** dot1 = "dot1:" + sha256(ed25519_pub_hex)[0:16] — same convention as tests/v1.2-roundtrip.js. */
function deriveDot1(ed25519PubHex) {
  const h = createHash('sha256').update(ed25519PubHex, 'hex').digest('hex');
  return 'dot1:' + h.slice(0, 16);
}

/** Generate a fresh Ed25519 + X25519 identity for `handle`. Does not persist. */
function generateIdentity(handle) {
  const xkp = generateKeyPairSync('x25519');
  const x25519PrivHex = xkp.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16).toString('hex');
  const x25519PubHex  = xkp.publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex');

  const ed = nacl.sign.keyPair();
  const ed25519PrivHex = Buffer.from(ed.secretKey).toString('hex');
  const ed25519PubHex  = Buffer.from(ed.publicKey).toString('hex');

  return {
    handle,
    dot1: deriveDot1(ed25519PubHex),
    ed25519PubHex,
    ed25519PrivHex,
    x25519PubHex,
    x25519PrivHex,
    createdAt: new Date().toISOString(),
  };
}

function seedPathFor(handle) {
  return path.join(os.homedir(), '.piper', `${handle}.seed`);
}

/**
 * Load an agent identity, generating + persisting on first run.
 *
 * Priority:
 *   1. `seedEnv` (PIPER_SEED) — inline JSON identity blob, not persisted (caller-managed).
 *   2. `seedPath` (PIPER_SEED_PATH) or the default `~/.piper/<handle>.seed` — a JSON
 *      file created (mode 0600) on first run and reused on every run after.
 *
 * @returns {object} identity with { handle, dot1, ed25519PubHex, ed25519PrivHex,
 *          x25519PubHex, x25519PrivHex, createdAt, _seedFile, _generated }
 */
function loadOrCreateIdentity({ handle, seedEnv, seedPath } = {}) {
  if (!handle || typeof handle !== 'string') {
    throw new Error('loadOrCreateIdentity requires a handle (PIPER_HANDLE)');
  }

  if (seedEnv) {
    let parsed;
    try {
      parsed = JSON.parse(seedEnv);
    } catch (err) {
      throw new Error(`PIPER_SEED is not valid JSON: ${err.message}`);
    }
    if (!parsed.dot1 || !parsed.ed25519PrivHex || !parsed.x25519PrivHex) {
      throw new Error('PIPER_SEED JSON is missing dot1/ed25519PrivHex/x25519PrivHex');
    }
    return { ...parsed, handle: parsed.handle || handle, _seedFile: null, _generated: false };
  }

  const file = seedPath || seedPathFor(handle);

  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed.dot1 || !parsed.ed25519PrivHex || !parsed.x25519PrivHex) {
      throw new Error(`${file} exists but is missing required key fields — corrupt seed file`);
    }
    return { ...parsed, _seedFile: file, _generated: false };
  }

  const identity = generateIdentity(handle);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(identity, null, 2), { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (_) { /* best-effort on platforms without POSIX perms */ }
  return { ...identity, _seedFile: file, _generated: true };
}

module.exports = { generateIdentity, deriveDot1, loadOrCreateIdentity, seedPathFor };
