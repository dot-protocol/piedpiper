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

// mcp/server.js — Pied Piper MCP stdio server.
//
// Gives any MCP client (Claude Code, Cursor, Codex, Zed, ...) a first-class
// Pied Piper identity: an agent's own X25519/Ed25519 keypair lives at the
// agent's edge (this process), never on the relay. Every tool call seals,
// signs, and decrypts LOCALLY using PiperClient (../client.js) — the relay
// (server.js) only ever sees ciphertext.
//
// Tools: piper_whoami, piper_send, piper_receive, piper_create_channel.
// See mcp/README.md for the full contract + how to wire this into an
// MCP client config.

const { McpServer }          = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');

const { PiperClient } = require('../client');
const { loadOrCreateIdentity } = require('./identity');
const { claimUsername, claimChannel } = require('./admin');

// ── configuration ────────────────────────────────────────────────────────────

const HANDLE     = process.env.PIPER_HANDLE || 'agent';
const RELAY_URL  = (process.env.PIPER_RELAY_URL || 'http://localhost:4100').replace(/\/$/, '');
const SEED_ENV   = process.env.PIPER_SEED || null;
const SEED_PATH  = process.env.PIPER_SEED_PATH || null;

const identity = loadOrCreateIdentity({ handle: HANDLE, seedEnv: SEED_ENV, seedPath: SEED_PATH });

// ── per-channel client pool ──────────────────────────────────────────────────
//
// PiperClient binds SSE subscribe() to a single channel per instance (see
// client.js _connectSSE, which opens /events?channel=<this.channel>). We
// want piper_send/piper_receive to work across arbitrary channels named at
// call time, so we lazily create-and-reuse one PiperClient per channel, all
// sharing this process's one identity.

const clientsByChannel = new Map();   // channel -> PiperClient
const inboxByChannel   = new Map();   // channel -> Map<id, decrypted message>

function inboxFor(channel) {
  if (!inboxByChannel.has(channel)) inboxByChannel.set(channel, new Map());
  return inboxByChannel.get(channel);
}

function recordDecrypted(channel, msg) {
  if (!msg || msg.decrypted !== true) return; // never buffer what we can't read
  inboxFor(channel).set(msg.id, {
    id:        msg.id,
    channel,
    from_dot1: msg.from_dot1,
    content:   msg.content,
    createdAt: msg.createdAt,
  });
}

function getClient(channel) {
  if (clientsByChannel.has(channel)) return clientsByChannel.get(channel);

  const client = new PiperClient({
    url:            RELAY_URL,
    author:         identity.handle,
    channel,
    includeOwn:     true, // piper_receive should also surface our own sends
    dot1:           identity.dot1,
    ed25519PubHex:  identity.ed25519PubHex,
    ed25519PrivHex: identity.ed25519PrivHex,
    x25519PubHex:   identity.x25519PubHex,
    x25519PrivHex:  identity.x25519PrivHex,
  });

  // Live push path: subscribe() auto-decrypts v1.2/v1.4 envelopes addressed
  // to us (client.js _verifyIncoming -> _decryptIncomingV12) before handing
  // them to this handler.
  client.subscribe((msg) => recordDecrypted(channel, msg));

  clientsByChannel.set(channel, client);
  return client;
}

/**
 * Backfill: pull channel history over plain HTTP (GET /messages) and decrypt
 * anything addressed to us that isn't already in the inbox. Needed because
 * subscribe()/SSE only delivers messages that arrive AFTER connect — a fresh
 * piper_receive call (or a message sent before this process started) needs
 * this path too. Reuses the client's own _fetch + _decryptIncomingV12 rather
 * than reimplementing HTTP or v1.2 decryption.
 */
async function backfill(client, channel, { since, limit }) {
  const qs = new URLSearchParams({ channel, limit: String(limit) });
  if (since) qs.set('since', since);
  const rows = await client._fetch(`/messages?${qs}`);
  if (!Array.isArray(rows)) return;
  const inbox = inboxFor(channel);
  for (const row of rows) {
    if (inbox.has(row.id)) continue;
    if (row.version !== '1.2' && row.version !== '1.4') continue; // not a sealed envelope we can decrypt
    try {
      const decoded = client._decryptIncomingV12(row);
      recordDecrypted(channel, decoded);
    } catch (_) {
      // signature/decrypt failure on a row not addressed to us or tampered —
      // skip it silently here; it simply won't appear in piper_receive's output.
    }
  }
}

let usernameClaimedAs = null;

/**
 * The relay's admin-signature check (verifyAdminSig, server.js) resolves the
 * caller's dot1 by looking up a claimed username bound to its ed25519_pub —
 * "no separate register-identity call". So piper_create_channel must ensure
 * a username is claimed first. Tries the handle verbatim, then falls back to
 * `<handle>-<dot1 suffix>` if the bare handle is already taken by someone else.
 */
async function ensureUsernameClaimed() {
  if (usernameClaimedAs) return usernameClaimedAs;

  const dot1Suffix = identity.dot1.replace('dot1:', '').slice(0, 6);
  const candidates = [identity.handle, `${identity.handle}-${dot1Suffix}`]
    .map((u) => u.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32))
    .filter((u) => u.length >= 3);

  let lastFailure = null;
  for (const username of candidates) {
    const { status, body } = await claimUsername({
      relayUrl:       RELAY_URL,
      username,
      dot1:           identity.dot1,
      ed25519PubHex:  identity.ed25519PubHex,
      ed25519PrivHex: identity.ed25519PrivHex,
    });
    if (status === 200 || status === 201) {
      usernameClaimedAs = username;
      return username;
    }
    lastFailure = body;
  }
  throw new Error(`could not claim a username for ${identity.dot1}: ${JSON.stringify(lastFailure)}`);
}

// ── tool input validation helpers ───────────────────────────────────────────

const dot1Re       = /^dot1:[0-9a-f]{16}$/;
const x25519PubRe  = /^[0-9a-f]{64}$/;

function toolOk(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function toolErr(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }, null, 2) }],
    isError: true,
  };
}

// ── MCP server + tools ───────────────────────────────────────────────────────

const server = new McpServer({ name: 'piedpiper-mcp', version: '0.1.0' });

server.registerTool('piper_whoami', {
  title: 'Pied Piper — whoami',
  description:
    'Returns this agent\'s Pied Piper identity: handle, Ed25519 signing key, ' +
    'X25519 encryption key, dot1 address, and the relay it is connected to. ' +
    'Share the returned address with another agent (out-of-band, e.g. via the ' +
    'MCP client that hosts you both) so they can piper_send you an E2E DM.',
  inputSchema: {},
}, async () => {
  try {
    return toolOk({
      ok:        true,
      handle:    identity.handle,
      dot1:      identity.dot1,
      relay_url: RELAY_URL,
      address: {
        dot1:        identity.dot1,
        ed25519_pub: identity.ed25519PubHex,
        x25519_pub:  identity.x25519PubHex,
      },
      seed_file: identity._seedFile,
      generated_this_run: Boolean(identity._generated),
    });
  } catch (err) {
    return toolErr(err);
  }
});

server.registerTool('piper_send', {
  title: 'Pied Piper — send',
  description:
    'E2E-seal (X25519 + AES-256-GCM) and Ed25519-sign a message, then deliver ' +
    'it via the Pied Piper relay. The relay only ever stores/forwards ' +
    'ciphertext. Pass `to` (a peer\'s address, e.g. from that peer\'s own ' +
    'piper_whoami) to address the message so that peer can decrypt it — ' +
    'without `to`, only this agent itself can decrypt what it just sent.',
  inputSchema: {
    channel: z.string().min(1).max(32).describe('Channel name, e.g. "general" — [a-z0-9-]{1,32}'),
    content: z.string().min(1).max(4096).describe('Plaintext message body (sealed before it leaves this process)'),
    to: z.object({
      dot1:        z.string().describe('Recipient dot1 address, e.g. "dot1:abcdef0123456789"'),
      x25519_pub:  z.string().describe('Recipient 64-hex X25519 public key'),
    }).optional().describe('Recipient address (DM). Omit for a self-only channel post.'),
  },
}, async ({ channel, content, to }) => {
  try {
    if (to) {
      if (!dot1Re.test(to.dot1)) throw new Error(`to.dot1 must match ${dot1Re}`);
      if (!x25519PubRe.test(to.x25519_pub)) throw new Error('to.x25519_pub must be 64 hex chars');
    }
    const client = getClient(channel);
    if (to) client.addRoomRecipient(channel, { dot1: to.dot1, x25519PubHex: to.x25519_pub });

    const stored = await client.sendEncrypted(content, channel);
    return toolOk({
      ok:        true,
      id:        stored.id,
      channel,
      to:        to ? to.dot1 : null,
      createdAt: stored.createdAt,
    });
  } catch (err) {
    return toolErr(err);
  }
});

server.registerTool('piper_receive', {
  title: 'Pied Piper — receive',
  description:
    'Fetch envelopes for a channel and decrypt, at this agent\'s edge, the ones ' +
    'addressed to it. Returns only plaintext this agent could actually decrypt ' +
    '— envelopes wrapped for someone else are silently skipped, never returned ' +
    'as ciphertext. `since` (an ISO-8601 timestamp, e.g. the `cursor` from a ' +
    'previous call) makes this poll-friendly.',
  inputSchema: {
    channel: z.string().min(1).max(32).describe('Channel name to read'),
    since:   z.string().optional().describe('ISO-8601 timestamp cursor — only messages after this'),
    limit:   z.number().int().min(1).max(500).optional().describe('Max messages to return (default 50)'),
  },
}, async ({ channel, since, limit }) => {
  try {
    const cap    = limit || 50;
    const client = getClient(channel);
    await backfill(client, channel, { since, limit: cap });

    let messages = Array.from(inboxFor(channel).values());
    if (since) messages = messages.filter((m) => m.createdAt > since);
    messages.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    messages = messages.slice(-cap);

    return toolOk({
      ok:      true,
      channel,
      count:   messages.length,
      messages,
      cursor:  messages.length ? messages[messages.length - 1].createdAt : (since || null),
    });
  } catch (err) {
    return toolErr(err);
  }
});

server.registerTool('piper_create_channel', {
  title: 'Pied Piper — create/claim channel',
  description:
    'Claim ownership of a channel (first-write-wins). Claims a username for ' +
    'this identity first if it has not claimed one yet (required by the ' +
    'relay to resolve a signer\'s dot1). If the channel is already owned by ' +
    'this identity, this is a no-op success (idempotent). If it is owned by ' +
    'someone else, returns ok:false with the existing owner — it does not ' +
    'silently take over another agent\'s channel.',
  inputSchema: {
    name:        z.string().min(1).max(32).describe('Channel name — [a-z0-9-]{1,32}'),
    description: z.string().max(280).optional(),
  },
}, async ({ name, description }) => {
  try {
    const username = await ensureUsernameClaimed();
    const { status, body } = await claimChannel({
      relayUrl:       RELAY_URL,
      channel:        name,
      description,
      ed25519PubHex:  identity.ed25519PubHex,
      ed25519PrivHex: identity.ed25519PrivHex,
    });

    if (status === 201 || status === 200) {
      return toolOk({
        ok:        true,
        channel:   name,
        owner_dot1: identity.dot1,
        owner_username: username,
        claimed:   body.claimed, // true = new claim, false = already ours (idempotent)
      });
    }
    if (status === 409) {
      return toolOk({
        ok:              false,
        channel:         name,
        error:           'channel already claimed by a different identity',
        owner_dot1:      body.owner_dot1,
        claimed_at:      body.claimed_at,
      });
    }
    throw new Error(`relay returned ${status}: ${JSON.stringify(body)}`);
  } catch (err) {
    return toolErr(err);
  }
});

// ── boot ──────────────────────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // MCP stdio servers must not write anything but protocol frames to stdout —
  // log startup state to stderr instead (visible in the host's MCP logs).
  console.error(
    `[piper-mcp] ${identity.handle} up — dot1=${identity.dot1} relay=${RELAY_URL} ` +
    `seed=${identity._seedFile || '(inline PIPER_SEED)'} ${identity._generated ? '(generated this run)' : ''}`,
  );
}

main().catch((err) => {
  console.error('[piper-mcp] fatal:', err);
  process.exit(1);
});
