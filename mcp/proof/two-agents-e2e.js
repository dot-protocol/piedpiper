#!/usr/bin/env node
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

// mcp/proof/two-agents-e2e.js — real end-to-end proof that Pied Piper's own
// MCP server is a working E2E wire between two agents.
//
//   1. Boots a real relay (server.js) on a throwaway port + throwaway data dir.
//   2. Spawns TWO separate `mcp/server.js` processes as two agents with
//      DIFFERENT keypairs ("richard" and "gilfoyle") — each talks to the
//      relay via its own MCP client connection over stdio (real MCP
//      protocol, real subprocesses, not in-process function calls).
//   3. Drives them THROUGH THE MCP TOOL INTERFACE: richard calls piper_whoami,
//      shares its address with gilfoyle (out-of-band, the way you'd learn a
//      peer's PGP key), gilfoyle calls piper_whoami, richard piper_sends an
//      E2E DM addressed to gilfoyle, gilfoyle piper_receives and decrypts it.
//      Asserts the plaintext matches.
//   4. Cross-vantage verification: opens the relay's raw SQLite file (a FRESH
//      connection, outside both agents and outside the relay process) and
//      shows the stored row for that message — cipher_body is opaque
//      ciphertext, the plaintext string is not a substring of it, and the
//      legacy `content` column is NULL. This is the "verify from the outside"
//      step: it does not trust either agent's self-report of "it worked".
//
// Run: node mcp/proof/two-agents-e2e.js   (from the mcp/ dir, so
// node_modules resolves — see mcp/README.md)

const fs            = require('fs');
const os            = require('os');
const path          = require('path');
const net           = require('net');
const { spawn }     = require('child_process');
const Database      = require('better-sqlite3');

const { Client }               = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const REPO_ROOT   = path.join(__dirname, '..', '..');
const MCP_SERVER  = path.join(__dirname, '..', 'server.js');
const RELAY_ENTRY = path.join(REPO_ROOT, 'server.js');

let passed = 0;
let failed = 0;
function check(cond, label, detail) {
  if (cond) {
    console.log(`  PASS  ${label}`);
    passed++;
  } else {
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return res.json();
    } catch (err) {
      lastErr = err;
    }
    await sleep(250);
  }
  throw new Error(`relay never came up at ${url}: ${lastErr}`);
}

function textOf(callToolResult) {
  const block = callToolResult.content.find((c) => c.type === 'text');
  if (!block) throw new Error('tool result had no text content block');
  const parsed = JSON.parse(block.text);
  if (callToolResult.isError) {
    throw new Error(`tool returned an error: ${block.text}`);
  }
  return parsed;
}

function spawnAgent(handle, { relayUrl, seedPath }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_SERVER],
    env: {
      PATH: process.env.PATH,
      PIPER_HANDLE: handle,
      PIPER_RELAY_URL: relayUrl,
      PIPER_SEED_PATH: seedPath,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: `proof-${handle}`, version: '0.1.0' });
  return { client, transport };
}

async function main() {
  console.log('\n── Pied Piper MCP — two-agent E2E proof ──────────────────────────\n');

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'piper-mcp-proof-'));
  const dataDir = path.join(workDir, 'relay-data');
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const relayUrl = `http://127.0.0.1:${port}`;

  console.log(`relay data dir: ${dataDir}`);
  console.log(`relay url:      ${relayUrl}\n`);

  // 1. Boot the real relay as a subprocess.
  const relay = spawn(process.execPath, [RELAY_ENTRY], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let relayLog = '';
  relay.stdout.on('data', (d) => { relayLog += d.toString(); });
  relay.stderr.on('data', (d) => { relayLog += d.toString(); });

  let richard, gilfoyle;
  let exitCode = 1;

  try {
    const health = await waitForHealth(relayUrl);
    check(health.status === 'ok', 'relay booted and answered GET /health', JSON.stringify(health));

    // 2. Spawn two agents, each its own MCP server subprocess, own keypair.
    richard  = spawnAgent('richard',  { relayUrl, seedPath: path.join(workDir, 'richard.seed') });
    gilfoyle = spawnAgent('gilfoyle', { relayUrl, seedPath: path.join(workDir, 'gilfoyle.seed') });

    await richard.client.connect(richard.transport);
    await gilfoyle.client.connect(gilfoyle.transport);

    const richardTools = await richard.client.listTools();
    check(
      ['piper_whoami', 'piper_send', 'piper_receive', 'piper_create_channel']
        .every((name) => richardTools.tools.some((t) => t.name === name)),
      'MCP server exposes all four tools',
      richardTools.tools.map((t) => t.name).join(', '),
    );

    // 3. Drive them THROUGH THE MCP TOOL INTERFACE.
    const richardWho = textOf(await richard.client.callTool({ name: 'piper_whoami', arguments: {} }));
    check(richardWho.ok && /^dot1:[0-9a-f]{16}$/.test(richardWho.dot1), 'richard piper_whoami returns a valid dot1', JSON.stringify(richardWho));

    const gilfoyleWho = textOf(await gilfoyle.client.callTool({ name: 'piper_whoami', arguments: {} }));
    check(gilfoyleWho.ok && /^dot1:[0-9a-f]{16}$/.test(gilfoyleWho.dot1), 'gilfoyle piper_whoami returns a valid dot1', JSON.stringify(gilfoyleWho));

    check(richardWho.dot1 !== gilfoyleWho.dot1, 'the two agents have DIFFERENT keypairs/dot1');

    const CHANNEL = 'e2e-proof';
    const PLAINTEXT = `Gilfoyle, the pipes are the future. Verify me at ${new Date().toISOString()}.`;

    const sendResult = textOf(await richard.client.callTool({
      name: 'piper_send',
      arguments: { channel: CHANNEL, content: PLAINTEXT, to: gilfoyleWho.address },
    }));
    check(sendResult.ok && sendResult.id, 'richard piper_send (E2E, addressed to gilfoyle) succeeded', JSON.stringify(sendResult));

    // give the SSE relay a moment to fan the envelope out (belt) — piper_receive
    // also backfills from GET /messages regardless (suspenders).
    await sleep(700);

    const recv = textOf(await gilfoyle.client.callTool({
      name: 'piper_receive',
      arguments: { channel: CHANNEL },
    }));
    check(recv.ok, 'gilfoyle piper_receive returned ok', JSON.stringify(recv));

    const decoded = (recv.messages || []).find((m) => m.id === sendResult.id);
    check(Boolean(decoded), 'gilfoyle received the specific message richard sent', JSON.stringify(recv.messages));
    check(decoded && decoded.content === PLAINTEXT, 'decrypted plaintext matches exactly what richard sent',
      decoded ? `got: ${JSON.stringify(decoded.content)}` : 'no message');
    check(decoded && decoded.from_dot1 === richardWho.dot1, 'decrypted message is correctly attributed to richard\'s dot1');

    console.log(`\n  richard  (${richardWho.dot1}) -> gilfoyle (${gilfoyleWho.dot1})`);
    console.log(`  sent:     "${PLAINTEXT}"`);
    console.log(`  received: "${decoded ? decoded.content : '(nothing)'}"\n`);

    // 3b. piper_create_channel — the fourth tool, exercised separately so it
    //     doesn't gate the message-exchange proof above on channel membership
    //     (claimed channels restrict posting to members — see server.js
    //     "v1.5 membership enforcement"; e2e-proof above deliberately stays
    //     unclaimed/open so both agents can post without an extra add-member step).
    const claimName = `richard-owns-${Date.now().toString(36)}`;
    const claim1 = textOf(await richard.client.callTool({
      name: 'piper_create_channel',
      arguments: { name: claimName, description: 'proof-owned channel' },
    }));
    check(claim1.ok && claim1.claimed === true, 'richard piper_create_channel claims a fresh channel', JSON.stringify(claim1));
    check(claim1.owner_dot1 === richardWho.dot1, 'claimed channel owner_dot1 matches richard');

    const claim2 = textOf(await richard.client.callTool({
      name: 'piper_create_channel',
      arguments: { name: claimName },
    }));
    check(claim2.ok && claim2.claimed === false, 'repeat claim by richard is idempotent (claimed:false, no error)', JSON.stringify(claim2));

    const claim3 = textOf(await gilfoyle.client.callTool({
      name: 'piper_create_channel',
      arguments: { name: claimName },
    }));
    check(claim3.ok === false && claim3.owner_dot1 === richardWho.dot1, 'gilfoyle cannot silently take over richard\'s channel — ok:false with real owner reported', JSON.stringify(claim3));

    // 4. Cross-vantage: raw SQLite row, from a fresh connection outside both
    //    agent processes and outside the relay process.
    const dbPath = path.join(dataDir, 'piperchat.db');
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    const row = db.prepare(
      'SELECT id, channel, content, cipher_body, wraps_json, encrypted, from_dot1 FROM messages WHERE id = ?',
    ).get(sendResult.id);
    db.close();

    check(Boolean(row), 'raw SQLite row for the message exists on the relay', dbPath);
    check(row && row.encrypted === 1, 'relay marked the row as encrypted (v1.2 sealed body)');
    // server.js stores a fixed legacy-compat placeholder in `content` for encrypted
    // rows (see server.js: storedContent = encrypted ? '[encrypted v1.2 message —
    // upgrade client]' : content) — it never sees or stores the real plaintext.
    check(
      row && row.content === '[encrypted v1.2 message — upgrade client]',
      '`content` column holds only the fixed legacy-compat placeholder, never the real plaintext',
      JSON.stringify(row && row.content),
    );
    check(row && typeof row.cipher_body === 'string' && row.cipher_body.length > 0, 'relay stored a non-empty cipher_body blob');
    check(
      row && !row.cipher_body.includes(Buffer.from(PLAINTEXT, 'utf8').toString('base64').slice(0, 20)),
      'cipher_body does not contain the plaintext (even base64-encoded) as a substring',
    );
    // Try a plaintext byte-substring scan against the raw column dump too —
    // this is the "read the wire like an attacker with DB access would" check.
    const wireDump = JSON.stringify(row);
    check(!wireDump.includes(PLAINTEXT), 'the plaintext string does not appear ANYWHERE in the raw stored row');

    console.log('\n  ── raw SQLite row (what the relay actually stored) ──────────────');
    console.log(`  id:          ${row.id}`);
    console.log(`  channel:     ${row.channel}`);
    console.log(`  from_dot1:   ${row.from_dot1}`);
    console.log(`  encrypted:   ${row.encrypted}`);
    console.log(`  content:     ${JSON.stringify(row.content)}  <- fixed placeholder, never the real plaintext`);
    console.log(`  cipher_body: ${row.cipher_body.slice(0, 80)}...  (${row.cipher_body.length} b64 chars, opaque)`);
    console.log('  ──────────────────────────────────────────────────────────────\n');

    exitCode = failed === 0 ? 0 : 1;
  } catch (err) {
    console.error('\nFATAL:', err);
    exitCode = 1;
  } finally {
    // cleanup — close what we opened.
    try { if (richard) await richard.client.close(); } catch (_) {}
    try { if (gilfoyle) await gilfoyle.client.close(); } catch (_) {}
    try { relay.kill('SIGTERM'); } catch (_) {}
    await sleep(200);
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
  }

  console.log(`\n── ${passed} passed, ${failed} failed ──────────────────────────────────────\n`);
  if (exitCode !== 0 || failed > 0) {
    console.log('relay log tail:\n' + relayLog.split('\n').slice(-30).join('\n'));
  }
  process.exit(exitCode !== 0 ? exitCode : (failed > 0 ? 1 : 0));
}

main();
