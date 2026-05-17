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

const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');
const { randomUUID } = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'piperchat.db');

let _db = null;

function getDb() {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.pragma('synchronous = NORMAL');
  _db.pragma('foreign_keys = ON');
  _applySchema(_db);
  return _db;
}

function _applySchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id               TEXT PRIMARY KEY,
      channel          TEXT NOT NULL DEFAULT 'main',
      author_pubkey    TEXT NOT NULL,
      author_name      TEXT NOT NULL,
      content          TEXT NOT NULL,
      created_at       TEXT NOT NULL,
      prev_hash        TEXT,
      signature        TEXT,
      signed_at        INTEGER,
      legacy           INTEGER NOT NULL DEFAULT 0,
      -- v1.1 DOT-native fields (nullable for backwards compat with v1.0 rows)
      from_dot1        TEXT,
      from_ed25519_pub TEXT,
      sig              TEXT,
      signed           INTEGER NOT NULL DEFAULT 0,
      unsigned_legacy  INTEGER NOT NULL DEFAULT 0,
      attachments_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_messages_channel_time
      ON messages(channel, created_at);

    CREATE TABLE IF NOT EXISTS channels (
      name          TEXT PRIMARY KEY,
      created_at    TEXT NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0,
      last_activity TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_channels_activity
      ON channels(last_activity DESC);

    CREATE TABLE IF NOT EXISTS keys (
      pubkey      TEXT PRIMARY KEY,
      first_seen  TEXT NOT NULL,
      last_seen   TEXT NOT NULL,
      message_count INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Idempotent column additions for existing databases (ALTER TABLE IF NOT EXISTS
  // is not supported by SQLite; wrap each in a try/catch instead).
  const addIfMissing = (sql) => { try { db.exec(sql); } catch (_) {} };
  // v1.1 columns
  addIfMissing(`ALTER TABLE messages ADD COLUMN from_dot1        TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN from_ed25519_pub TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN sig              TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN signed           INTEGER NOT NULL DEFAULT 0`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN unsigned_legacy  INTEGER NOT NULL DEFAULT 0`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN attachments_json TEXT`);
  // v1.2 E2E encryption columns
  addIfMissing(`ALTER TABLE messages ADD COLUMN from_x25519_pub  TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN cipher_body       TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN wraps_json        TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN encrypted         INTEGER NOT NULL DEFAULT 0`);
  // v1.3 username columns
  addIfMissing(`ALTER TABLE messages ADD COLUMN username          TEXT`);

  // v1.4 wire compression descriptor (NULL = plaintext body, "zstd-dict-v1" = compressed)
  addIfMissing(`ALTER TABLE messages ADD COLUMN comp              TEXT`);

  // v1.5 reply / reaction / read-ack columns. All NULL on v1.2/v1.3/v1.4 messages.
  // in_reply_to: id of the message this one threads under (signed-when-present).
  // reaction_target + reaction_emoji: a reaction to another message id (the body
  //   cipher is still encrypted and may carry a duplicate of the emoji for older
  //   clients).
  // read_ack: id of the message this envelope acknowledges as read.
  addIfMissing(`ALTER TABLE messages ADD COLUMN in_reply_to       TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN reaction_target   TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN reaction_emoji    TEXT`);
  addIfMissing(`ALTER TABLE messages ADD COLUMN read_ack          TEXT`);

  // v1.3 usernames registry
  db.exec(`
    CREATE TABLE IF NOT EXISTS usernames (
      username     TEXT PRIMARY KEY,
      dot1         TEXT NOT NULL,
      claimed_at   REAL NOT NULL,
      ed25519_pub  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_usernames_dot1 ON usernames(dot1);
  `);

  // v1.5 web push subscriptions — keyed by recipient_dot1 so DM push targeting
  // matches the existing wraps[].recipient_dot1 routing.
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      dot1        TEXT NOT NULL,
      endpoint    TEXT NOT NULL,
      p256dh      TEXT NOT NULL,
      auth        TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      UNIQUE(dot1, endpoint)
    );
    CREATE INDEX IF NOT EXISTS idx_push_by_dot1 ON push_subscriptions(dot1);
  `);

  // v1.6 one-time prekeys for forward secrecy. Each recipient publishes a
  // pool of X25519 prekey *public keys* (signed by their static ed25519). A
  // sender claims one unclaimed prekey atomically; the recipient deletes the
  // matched private key locally after successful decrypt. Compromise of the
  // recipient's static keys later cannot decrypt past messages — the prekey
  // private no longer exists.
  //
  // The server never sees the prekey private. Storage is pub-only.
  db.exec(`
    CREATE TABLE IF NOT EXISTS prekeys (
      dot1            TEXT NOT NULL,
      prekey_id       TEXT NOT NULL,           -- caller-generated random 16 hex
      x25519_pub      TEXT NOT NULL,           -- 64 hex
      ed25519_pub     TEXT NOT NULL,           -- owner's static ed25519 (verifies sig)
      sig             TEXT NOT NULL,           -- ed25519 over "prekey:<dot1>:<prekey_id>:<x25519_pub>"
      claimed         INTEGER NOT NULL DEFAULT 0,
      claimed_by      TEXT,                    -- dot1 of claimer (optional)
      claimed_at      TEXT,                    -- ISO-8601 when claimed
      created_at      TEXT NOT NULL,
      PRIMARY KEY (dot1, prekey_id)
    );
    CREATE INDEX IF NOT EXISTS idx_prekeys_unclaimed
      ON prekeys(dot1, claimed, created_at);
  `);

  // v1.5 channel ownership + membership + audit log. Membership is OPT-IN:
  // unclaimed channels remain open (anyone can post). Once a channel is
  // claimed (first-write-wins), only members may post and only owner/admins
  // may modify the roster. The protocol layer (sealed bodies, signatures)
  // is unchanged; this is product-layer RBAC enforced at /messages.
  db.exec(`
    CREATE TABLE IF NOT EXISTS channel_owners (
      channel        TEXT PRIMARY KEY,
      owner_dot1     TEXT NOT NULL,
      owner_name     TEXT,
      claimed_at     TEXT NOT NULL,
      description    TEXT,
      branding_json  TEXT
    );

    CREATE TABLE IF NOT EXISTS channel_members (
      channel        TEXT NOT NULL,
      dot1           TEXT NOT NULL,
      username       TEXT,
      role           TEXT NOT NULL DEFAULT 'member',
      added_by       TEXT,
      added_at       TEXT NOT NULL,
      PRIMARY KEY (channel, dot1)
    );
    CREATE INDEX IF NOT EXISTS idx_members_dot1 ON channel_members(dot1);

    CREATE TABLE IF NOT EXISTS channel_audit (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      channel      TEXT NOT NULL,
      event_type   TEXT NOT NULL,
      actor_dot1   TEXT NOT NULL,
      target_dot1  TEXT,
      details      TEXT,
      ts           TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_channel ON channel_audit(channel, ts DESC);
  `);
}

// ── channel helpers ──────────────────────────────────────────────────────────

const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;
function validateChannelName(name) {
  return typeof name === 'string' && CHANNEL_RE.test(name);
}

function ensureChannel(db, name) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO channels (name, created_at, message_count, last_activity)
    VALUES (?, ?, 0, ?)
  `).run(name, now, now);
}

function touchChannel(db, name, now) {
  db.prepare(`
    UPDATE channels SET message_count = message_count + 1, last_activity = ?
    WHERE name = ?
  `).run(now, name);
}

function touchKey(db, pubkey, now) {
  db.prepare(`
    INSERT INTO keys (pubkey, first_seen, last_seen, message_count)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(pubkey) DO UPDATE SET
      last_seen = excluded.last_seen,
      message_count = message_count + 1
  `).run(pubkey, now, now);
}

// ── write ────────────────────────────────────────────────────────────────────

const _insertMsg = (db) => db.prepare(`
  INSERT OR IGNORE INTO messages
    (id, channel, author_pubkey, author_name, content, created_at, prev_hash, signature, signed_at, legacy,
     from_dot1, from_ed25519_pub, sig, signed, unsigned_legacy, attachments_json,
     from_x25519_pub, cipher_body, wraps_json, encrypted, username, comp,
     in_reply_to, reaction_target, reaction_emoji, read_ack)
  VALUES
    (@id, @channel, @author_pubkey, @author_name, @content, @created_at, @prev_hash, @signature, @signed_at, @legacy,
     @from_dot1, @from_ed25519_pub, @sig, @signed, @unsigned_legacy, @attachments_json,
     @from_x25519_pub, @cipher_body, @wraps_json, @encrypted, @username, @comp,
     @in_reply_to, @reaction_target, @reaction_emoji, @read_ack)
`);

function insertMessage(msg) {
  const db  = getDb();
  const now = msg.created_at || new Date().toISOString();
  ensureChannel(db, msg.channel);
  _insertMsg(db).run(msg);
  touchChannel(db, msg.channel, now);
  touchKey(db, msg.author_pubkey, now);
}

// ── read ─────────────────────────────────────────────────────────────────────

function getMessages({ channel = 'main', limit = 100, since } = {}) {
  const db = getDb();
  if (since) {
    // since = ISO timestamp; return messages after that time
    return db.prepare(`
      SELECT * FROM messages
      WHERE channel = ? AND created_at > ?
      ORDER BY created_at ASC
      LIMIT ?
    `).all(channel, since, limit);
  }
  return db.prepare(`
    SELECT * FROM messages
    WHERE channel = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(channel, limit).reverse();
}

function getLastMessage(channel) {
  return getDb().prepare(`
    SELECT * FROM messages WHERE channel = ? ORDER BY created_at DESC LIMIT 1
  `).get(channel);
}

function getMessage(id) {
  return getDb().prepare('SELECT * FROM messages WHERE id = ?').get(id);
}

function countMessages() {
  return getDb().prepare('SELECT COUNT(*) as n FROM messages').get().n;
}

function countKeys() {
  return getDb().prepare('SELECT COUNT(*) as n FROM keys').get().n;
}

function getChannels() {
  return getDb().prepare(`
    SELECT name, created_at, message_count, last_activity
    FROM channels
    ORDER BY last_activity DESC
  `).all();
}

function getChannelCount() {
  return getDb().prepare('SELECT COUNT(*) as n FROM channels').get().n;
}

// ── usernames ────────────────────────────────────────────────────────────────

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
function validateUsername(name) {
  return typeof name === 'string' && USERNAME_RE.test(name);
}

/**
 * Claim a username. Returns:
 *   { ok: true,  claimed: true,  row }   — new claim
 *   { ok: true,  claimed: false, row }   — already claimed by same dot1 (idempotent)
 *   { ok: false, conflict: true, row }   — taken by different dot1
 */
function claimUsername(username, dot1, ed25519_pub) {
  const db  = getDb();
  const now = Date.now();
  const existing = db.prepare('SELECT * FROM usernames WHERE username = ?').get(username);
  if (existing) {
    if (existing.dot1 === dot1) {
      return { ok: true, claimed: false, row: existing };
    }
    return { ok: false, conflict: true, row: existing };
  }
  const row = { username, dot1, claimed_at: now, ed25519_pub };
  db.prepare(`
    INSERT INTO usernames (username, dot1, claimed_at, ed25519_pub) VALUES (?,?,?,?)
  `).run(username, dot1, now, ed25519_pub);
  return { ok: true, claimed: true, row };
}

function getUsernameByName(username) {
  return getDb().prepare('SELECT * FROM usernames WHERE username = ?').get(username) || null;
}

function getUsernameByDot1(dot1) {
  return getDb().prepare('SELECT * FROM usernames WHERE dot1 = ?').get(dot1) || null;
}

function getRecentUsernames(limit = 50) {
  return getDb().prepare('SELECT username, dot1, claimed_at FROM usernames ORDER BY claimed_at DESC LIMIT ?').all(limit);
}

// ── push subscriptions ──────────────────────────────────────────────────────

function addPushSubscription({ dot1, endpoint, p256dh, auth }) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR REPLACE INTO push_subscriptions (dot1, endpoint, p256dh, auth, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(dot1, endpoint, p256dh, auth, now);
}

function removePushSubscription({ dot1, endpoint }) {
  getDb().prepare('DELETE FROM push_subscriptions WHERE dot1 = ? AND endpoint = ?').run(dot1, endpoint);
}

function removePushSubscriptionByEndpoint(endpoint) {
  getDb().prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

function getPushSubscriptionsForDot1(dot1) {
  return getDb().prepare(
    'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE dot1 = ?'
  ).all(dot1);
}

function countPushSubscriptions() {
  return getDb().prepare('SELECT COUNT(*) as n FROM push_subscriptions').get().n;
}

// ── legacy JSON migration ────────────────────────────────────────────────────

function migrateFromJson(jsonPath) {
  if (!fs.existsSync(jsonPath)) return 0;
  const db = getDb();
  const existing = db.prepare('SELECT COUNT(*) as n FROM messages').get().n;
  if (existing > 0) return 0; // only migrate into empty db

  let raw;
  try { raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')); } catch (_) { return 0; }
  if (!Array.isArray(raw) || raw.length === 0) return 0;

  const insertMany = db.transaction((items) => {
    let imported = 0;
    for (const m of items) {
      const channel   = (m.channel && validateChannelName(m.channel)) ? m.channel : 'main';
      const author    = typeof m.author === 'string' ? m.author.slice(0, 64) : 'unknown';
      const content   = typeof m.content === 'string' ? m.content.slice(0, 4096) : '';
      if (!content) continue;
      const legacy_pubkey = 'legacy-' + randomUUID().slice(0, 8);
      const msg = {
        id:           m.id || randomUUID(),
        channel,
        author_pubkey: legacy_pubkey,
        author_name:  author,
        content,
        created_at:   m.createdAt || new Date().toISOString(),
        prev_hash:    m.prev || null,
        signature:    null,
        signed_at:    null,
        legacy:       1,
      };
      try { insertMessage(msg); imported++; } catch (_) {}
    }
    return imported;
  });

  const count = insertMany(raw);
  console.log(`[db] migrated ${count} messages from ${jsonPath}`);
  return count;
}

// ── v1.6 one-time prekeys (forward secrecy) ─────────────────────────────────

/**
 * Bulk-publish a batch of prekeys. Pre-validated signatures by caller.
 * Returns { inserted, conflicts } counts. Conflicts (same dot1+prekey_id
 * already present) are ignored silently — idempotent publish.
 */
function publishPrekeys({ dot1, ed25519_pub, prekeys }) {
  const db  = getDb();
  const now = new Date().toISOString();
  const ins = db.prepare(`
    INSERT OR IGNORE INTO prekeys
      (dot1, prekey_id, x25519_pub, ed25519_pub, sig, claimed, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  let inserted = 0;
  const txn = db.transaction(() => {
    for (const pk of prekeys) {
      const info = ins.run(dot1, pk.prekey_id, pk.x25519_pub, ed25519_pub, pk.sig, now);
      if (info.changes > 0) inserted++;
    }
  });
  txn();
  return { inserted, total: prekeys.length };
}

/**
 * Claim one unclaimed prekey for `dot1`. Atomic — the chosen row is
 * marked claimed in the same transaction so two concurrent callers cannot
 * pick the same prekey. Returns the prekey row or null if pool empty.
 */
function claimPrekey({ dot1, claimer_dot1 = null }) {
  const db = getDb();
  const now = new Date().toISOString();
  const txn = db.transaction(() => {
    const row = db.prepare(`
      SELECT prekey_id, x25519_pub, ed25519_pub, sig
      FROM prekeys
      WHERE dot1 = ? AND claimed = 0
      ORDER BY created_at ASC
      LIMIT 1
    `).get(dot1);
    if (!row) return null;
    db.prepare(`
      UPDATE prekeys SET claimed = 1, claimed_by = ?, claimed_at = ?
      WHERE dot1 = ? AND prekey_id = ?
    `).run(claimer_dot1, now, dot1, row.prekey_id);
    return { ...row, dot1, claimed_at: now };
  });
  return txn();
}

function countUnclaimedPrekeys(dot1) {
  return getDb().prepare(
    'SELECT COUNT(*) AS n FROM prekeys WHERE dot1 = ? AND claimed = 0'
  ).get(dot1).n;
}

function countTotalPrekeys(dot1) {
  return getDb().prepare(
    'SELECT COUNT(*) AS n FROM prekeys WHERE dot1 = ?'
  ).get(dot1).n;
}

function getPrekey({ dot1, prekey_id }) {
  return getDb().prepare(
    'SELECT * FROM prekeys WHERE dot1 = ? AND prekey_id = ?'
  ).get(dot1, prekey_id) || null;
}

// ── channel ownership / membership / audit ──────────────────────────────────

/**
 * Claim ownership of a channel. First-write-wins.
 * Returns:
 *   { ok: true,  claimed: true,  row }   — new ownership
 *   { ok: true,  claimed: false, row }   — already owned by same dot1 (idempotent)
 *   { ok: false, conflict: true, row }   — already owned by different dot1
 */
function claimChannel({ channel, owner_dot1, owner_name, description, branding_json }) {
  const db  = getDb();
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM channel_owners WHERE channel = ?').get(channel);
  if (existing) {
    if (existing.owner_dot1 === owner_dot1) {
      return { ok: true, claimed: false, row: existing };
    }
    return { ok: false, conflict: true, row: existing };
  }
  db.prepare(`
    INSERT INTO channel_owners (channel, owner_dot1, owner_name, claimed_at, description, branding_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(channel, owner_dot1, owner_name || null, now, description || null, branding_json || null);
  // Owner is also the first member (with role=owner).
  db.prepare(`
    INSERT OR IGNORE INTO channel_members (channel, dot1, username, role, added_by, added_at)
    VALUES (?, ?, ?, 'owner', ?, ?)
  `).run(channel, owner_dot1, owner_name || null, owner_dot1, now);
  return { ok: true, claimed: true, row: { channel, owner_dot1, owner_name, claimed_at: now } };
}

function getChannelOwner(channel) {
  return getDb().prepare('SELECT * FROM channel_owners WHERE channel = ?').get(channel) || null;
}

function isChannelClaimed(channel) {
  return !!getChannelOwner(channel);
}

function updateChannelBranding({ channel, description, branding_json }) {
  const db = getDb();
  const fields = [];
  const vals = [];
  if (description !== undefined)   { fields.push('description = ?');   vals.push(description); }
  if (branding_json !== undefined) { fields.push('branding_json = ?'); vals.push(branding_json); }
  if (fields.length === 0) return false;
  vals.push(channel);
  const info = db.prepare(`UPDATE channel_owners SET ${fields.join(', ')} WHERE channel = ?`).run(...vals);
  return info.changes > 0;
}

function getMember(channel, dot1) {
  return getDb().prepare('SELECT * FROM channel_members WHERE channel = ? AND dot1 = ?').get(channel, dot1) || null;
}

function isMember(channel, dot1) {
  return !!getMember(channel, dot1);
}

function isOwner(channel, dot1) {
  const m = getMember(channel, dot1);
  return !!m && m.role === 'owner';
}

function isAdmin(channel, dot1) {
  const m = getMember(channel, dot1);
  return !!m && (m.role === 'owner' || m.role === 'admin');
}

function addMember({ channel, dot1, username, role = 'member', added_by }) {
  const db = getDb();
  const now = new Date().toISOString();
  const r = (role === 'admin' || role === 'owner' || role === 'member') ? role : 'member';
  db.prepare(`
    INSERT INTO channel_members (channel, dot1, username, role, added_by, added_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel, dot1) DO UPDATE SET
      username = COALESCE(excluded.username, channel_members.username),
      role     = excluded.role,
      added_by = excluded.added_by,
      added_at = excluded.added_at
  `).run(channel, dot1, username || null, r, added_by || null, now);
  return getMember(channel, dot1);
}

function removeMember({ channel, dot1 }) {
  const db = getDb();
  // Owner cannot be removed (use transferOwnership for that).
  const m = getMember(channel, dot1);
  if (!m) return { ok: false, reason: 'not_member' };
  if (m.role === 'owner') return { ok: false, reason: 'cannot_remove_owner' };
  const info = db.prepare('DELETE FROM channel_members WHERE channel = ? AND dot1 = ?').run(channel, dot1);
  return { ok: info.changes > 0 };
}

function setMemberRole({ channel, dot1, role }) {
  const r = (role === 'admin' || role === 'member') ? role : null;
  if (!r) return { ok: false, reason: 'invalid_role' };
  const m = getMember(channel, dot1);
  if (!m) return { ok: false, reason: 'not_member' };
  if (m.role === 'owner') return { ok: false, reason: 'cannot_demote_owner' };
  getDb().prepare('UPDATE channel_members SET role = ? WHERE channel = ? AND dot1 = ?').run(r, channel, dot1);
  return { ok: true, row: getMember(channel, dot1) };
}

function listMembers(channel) {
  return getDb().prepare(`
    SELECT channel, dot1, username, role, added_by, added_at
    FROM channel_members
    WHERE channel = ?
    ORDER BY
      CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
      added_at ASC
  `).all(channel);
}

function listChannelsForMember(dot1) {
  return getDb().prepare(`
    SELECT channel, role, added_at FROM channel_members
    WHERE dot1 = ? ORDER BY added_at DESC
  `).all(dot1);
}

function logAuditEvent({ channel, event_type, actor_dot1, target_dot1, details }) {
  const now = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO channel_audit (channel, event_type, actor_dot1, target_dot1, details, ts)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(channel, event_type, actor_dot1, target_dot1 || null, details || null, now);
}

function getAuditLog(channel, limit = 100) {
  return getDb().prepare(`
    SELECT id, channel, event_type, actor_dot1, target_dot1, details, ts
    FROM channel_audit WHERE channel = ?
    ORDER BY ts DESC LIMIT ?
  `).all(channel, limit);
}

// ── close ────────────────────────────────────────────────────────────────────
function close() {
  if (_db) { _db.close(); _db = null; }
}

module.exports = {
  getDb,
  validateChannelName,
  insertMessage,
  getMessages,
  getLastMessage,
  getMessage,
  countMessages,
  countKeys,
  getChannels,
  getChannelCount,
  migrateFromJson,
  close,
  // v1.3 username registry
  validateUsername,
  claimUsername,
  getUsernameByName,
  getUsernameByDot1,
  getRecentUsernames,
  // v1.5 push subscriptions
  addPushSubscription,
  removePushSubscription,
  removePushSubscriptionByEndpoint,
  getPushSubscriptionsForDot1,
  countPushSubscriptions,
  // v1.6 prekeys (forward secrecy)
  publishPrekeys,
  claimPrekey,
  countUnclaimedPrekeys,
  countTotalPrekeys,
  getPrekey,
  // v1.5 channel ownership / membership / audit
  claimChannel,
  getChannelOwner,
  isChannelClaimed,
  updateChannelBranding,
  getMember,
  isMember,
  isOwner,
  isAdmin,
  addMember,
  removeMember,
  setMemberRole,
  listMembers,
  listChannelsForMember,
  logAuditEvent,
  getAuditLog,
};
