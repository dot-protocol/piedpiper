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

// admin.js — ed25519-signed admin calls (username claim, channel claim) that
// PiperClient itself does not expose. Signs the exact canonical byte forms
// the relay's verifyAdminSig()/username-claim handler expects (server.js):
//   - username claim: `claim:<username>:<dot1>`
//   - channel  claim: `claim:<channel>:-:<ts>`  (ts = ms epoch, ±300s replay window)
//
// Uses Node 22's built-in global `fetch` — no new HTTP dependency. Signing
// uses `tweetnacl`, already a root dependency (resolved via node_modules walk-up).

const nacl = require('tweetnacl');

async function postJson(url, payload) {
  const res  = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload),
  });
  let body;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}

/**
 * POST /usernames/claim — first-claim-wins binding of ed25519_pub <-> dot1
 * under a human-readable username. Required before a signed admin action
 * like a channel claim will resolve (verifyAdminSig looks up dot1 by
 * ed25519_pub in the usernames table).
 */
async function claimUsername({ relayUrl, username, dot1, ed25519PubHex, ed25519PrivHex }) {
  const claimBytes = Buffer.from(`claim:${username}:${dot1}`, 'utf8');
  const sig = Buffer.from(
    nacl.sign.detached(claimBytes, Buffer.from(ed25519PrivHex, 'hex')),
  ).toString('hex');
  return postJson(`${relayUrl}/usernames/claim`, {
    username,
    dot1,
    ed25519_pub: ed25519PubHex,
    sig,
  });
}

/** POST /channels/:name/claim — first-write-wins channel ownership. */
async function claimChannel({ relayUrl, channel, description, ed25519PubHex, ed25519PrivHex }) {
  const ts = Date.now();
  const bytes = Buffer.from(`claim:${channel}:-:${ts}`, 'utf8');
  const sig = Buffer.from(
    nacl.sign.detached(bytes, Buffer.from(ed25519PrivHex, 'hex')),
  ).toString('hex');
  return postJson(`${relayUrl}/channels/${channel}/claim`, {
    ts,
    ed25519_pub: ed25519PubHex,
    sig,
    description: description || null,
  });
}

module.exports = { claimUsername, claimChannel };
