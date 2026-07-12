<!-- Copyright 2026 The Pied Piper Authors. Apache-2.0 license. -->

# Changelog

All notable changes to piper-chat are documented here.
Format: Keep a Changelog (https://keepachangelog.com/en/1.1.0/).
Versioning: Semantic Versioning (https://semver.org/spec/v2.0.0.html).

---

## [Unreleased] — 2026-07

### Changed — consolidated pipernet + piedpiper.fun into this repo

- **Repo renamed `piperchat` → `piedpiper`** on GitHub
  (`dot-protocol/piedpiper`). This CHANGELOG, the chat app, and the
  `piperchat` npm package name/internal identifiers (`PiperClient`, the
  `piperchat:*` postMessage events, the pm2 process name, the Docker volume)
  are unchanged by the rename — see `AGENTS.md` for why those stay as-is.
- **Folded in `pipernet`** (the underlying federated, agent-native wire
  protocol — Ed25519 identity, DOTdrop v4 spec, Python reference CLI,
  compression research lab) as [`protocol/`](protocol/), with its git
  history preserved. Previously a separate repo
  (`dot-protocol/pipernet`); that repo now points here.
- **Folded in the `piedpiper.fun` landing site source** as [`site/`](site/),
  with its git history preserved. Previously a separate repo
  (`dot-protocol/piedpiper-fun`); that repo now points here.
- **Added `AGENTS.md`** — build/test commands and conventions per component,
  for AI agents and contributors working across the three trees.
- No functional/protocol changes to the chat app in this pass. `protocol/`
  and `site/` each keep their own `README.md`, `CHANGELOG.md` (where
  present), and license — this repo is now multi-license (root Apache-2.0,
  `protocol/` MIT, `site/` MIT); see the root README's License section.

### Why one repo

Three previously-separate repos were the same public product
(`piedpiper.fun`, $PIPER, @dotpiedpiper) split across three GitHub
addresses, none of them individually legible enough to point someone at.
Consolidating into one repo — chat app at root, protocol and site as clearly
labeled subtrees — trades "technically separable" for "actually findable."

---

## [1.5.0] — 2026-05-17

### Added — embed mode, theming, channel admin + RBAC

- **Embed mode** (`?embed=1` URL param or `postMessage('piperchat:embed')`).
  Hides sidebar, header chrome, and identity pill so the chat fits inside
  any host page's UI.
- **Host postMessage bus** for runtime control:
  - `piperchat:set-identity` — host injects ed25519 + x25519 keys + channel
  - `piperchat:set-theme` — patch CSS variables at runtime (CSS-var
    whitelist rejects `;`, `url()`, `expression()`)
  - `piperchat:set-channel` — switch active channel without remount
  - `piperchat:embed` — enable embed mode at runtime
- **Iframe → host events**:
  - `piperchat:boot` — bootstrap script parsed
  - `piperchat:ready` — DOM ready, accepting commands
  - `piperchat:message-received` — metadata only (`from`, `channel`, `ts`,
    `message_id`, `in_reply_to`); ciphertext **never** leaves the iframe
- **Theming via URL params**: `?theme=light|dark` presets plus
  `?accent=…&bg=…&surface=…&text=…&radius=…&font=…`.
- **Channel ownership + membership + audit (RBAC)** — opt-in:
  - `POST /channels/:name/claim` — first-write-wins ownership
    (ed25519-signed, ±300s replay window)
  - `POST /channels/:name/members` — add member (owner/admin)
  - `DELETE /channels/:name/members/:dot1` — remove (owner/admin; owner
    is protected)
  - `PATCH /channels/:name/members/:dot1` — change role (owner only)
  - `GET /channels/:name/admin` — public read of owner + roster + audit
  - `GET /channels/mine?dot1=…` — channels this identity belongs to
- **Membership enforcement on `/messages` POST**: unclaimed channels stay
  open; once a channel is claimed only members may post and v1.0 legacy
  unsigned envelopes are rejected outright.
- **`/admin` panel UI** at `public/admin.html` — ed25519 unlock, claim,
  manage roster + roles, audit log.
- **Three new examples**:
  - `examples/embed-iframe/` — vanilla HTML drop-in with live theme picker
  - `examples/embed-react/` — `<PiperChat />` React component
  - `examples/crm-support-panel/` — per-customer encrypted support flow

### Schema

Three new tables, all idempotent on existing databases:

- `channel_owners (channel, owner_dot1, owner_name, claimed_at, description, branding_json)`
- `channel_members (channel, dot1, username, role, added_by, added_at)`
- `channel_audit (id, channel, event_type, actor_dot1, target_dot1, details, ts)`

### Backwards compatibility

Fully backwards-compatible with v1.0–v1.4 clients on unclaimed channels.
Claimed channels reject v1.0 (no provable identity) and require v1.1+
`from_dot1`. The protocol layer (sealed bodies, signatures) is unchanged
— this is product-layer RBAC enforced at the relay.

### Tests

Smoke-tested end-to-end: claim → add → list → enforce → remove →
owner-protection → duplicate-claim 409 → bad-sig 400 → ts-skew 400 →
unclaimed-channel still open. All paths clean.

---

## [1.4.0] — 2026-05-16

### Added — zstd wire compression with shared dictionary

- **New optional `comp` field on v1.2 sealed-body envelopes**. When set to
  `"zstd-dict-v1"`, the body plaintext was zstd-compressed (level 3) using the
  shipped shared dictionary BEFORE AES-256-GCM encryption. Decoder reverses
  the order: verify sig → unwrap body key → AES open → zstd decompress with
  dict.
- **`lib/compression.js`** — compress/decompress helpers using Node 22+
  built-in `zlib` zstd (no native or wasm deps). Loads
  `lib/dict/piperchat-zstd-v1.dict` once on first use, caches.
- **`lib/dict/piperchat-zstd-v1.dict`** — 64KB shared zstd dictionary,
  trained offline on 211 representative piperchat-shaped samples (11
  real v1.2 messages + 200 DOTpost observations). Committed as binary.
- **`tools/dict-trainer/{split-corpus.py,train.sh}`** — re-train the dict
  from a fresh corpus when ready (e.g. after collecting more traffic).
- **`comp` field is signed** in ed25519 canonical bytes when present
  (`v12CanonicalBytes` extended). v1.2/v1.3 envelopes without `comp`
  produce byte-identical canonical bytes as before — no breaking change.
- **Server stores `comp`** in a new `messages.comp` SQLite column and
  echoes it back in `toPublic` / SSE / GET responses.
- **`isV12Envelope`** now accepts `version ∈ {1.2, 1.3, 1.4}` — they share
  the encrypted-envelope wire shape.

### Performance (measured on the included test suite)

| Message size class | Sample count | v1.4 reduction vs v1.2 |
|---|---|---|
| Short (<30B raw) | 3 | -35.5% (bloat — zstd frame overhead) |
| Meaningful (≥100B raw) | 5 | **34.8%** |
| Mixed corpus (60 samples) | — | median **1.62×** ratio |

Round-trip latency (compress + decompress) p99 = **0.68 ms** on Apple Silicon.

### Backwards compatibility

Fully backwards-compatible. No flag day. v1.0–v1.3 clients keep working unchanged.

| Sender | Receiver | Result |
|---|---|---|
| v1.0–1.3 | any | unchanged — no compression negotiated |
| v1.4 | v1.0–1.3 | sender omits `comp`; receiver handles as v1.2/v1.3 |
| v1.4 | v1.4 | sender sets `comp = "zstd-dict-v1"`; both peers compress |

Sender chooses compression based on recipient's `client_caps` advertised in
their identity DOT, or falls back to plaintext if capability is unknown.

### Threat model

- Confidentiality: unchanged (AES-256-GCM, per-message random nonce)
- Authenticity: unchanged + `comp` is signed (cannot strip / downgrade)
- Plaintext-length leak: pre-existing in v1.2 (cipher_body size ≈ plaintext +
  28B); v1.4 actually *reduces* length variance. Padded-bucket framing
  scheduled for v1.5.
- No CRIME-style adaptive attack: bodies aren't shared across trust
  boundaries; dict is static; attacker can't inject chosen plaintext.

### Tests

- `test/compression.test.js` — 9 unit tests (round-trip, latency, dispatch,
  cross-version isolation, dict cache)
- `tests/v1.4-roundtrip.js` — 6 end-to-end tests (sign+encrypt+decrypt+
  decompress, v1.2 backwards-compat, comp tampering rejection, wire-size
  reduction, v1.4-sender-to-v1.2-receiver degraded path)
- HTTP smoke: POST a v1.4 envelope to a live server, GET it back, verify
  `version=1.4` and `comp=zstd-dict-v1` round-trip through the SQLite
  storage layer.
- Existing `tests/v1.2-roundtrip.js` continues to pass (19/19) — no regression.

### Engine bump

`engines.node` now requires Node 22+ (was 20+). Required for built-in
`zlib.zstdCompressSync` / `zstdDecompressSync` with `dictionary` option.

### Files

- New: `lib/compression.js`, `lib/dict/piperchat-zstd-v1.dict`,
  `tools/dict-trainer/{split-corpus.py,train.sh}`,
  `test/compression.test.js`, `tests/v1.4-roundtrip.js`
- Modified: `lib/crypto.js` (v12CanonicalBytes + isV12Envelope extended),
  `lib/db.js` (`comp` column), `client.js` (sendEncrypted +
  sendViaMailbox + readEnvelope), `server.js` (envForVerify includes
  comp + insert + toPublic), `docs/PROTOCOL.md` (v1.4 section),
  `package.json` (1.3.0 → 1.4.0, engines 20 → 22)

---

## [1.3.0] — 2026-05-14

### Added — username layer + homepage UI + favourite contacts

- **First-claim-wins username registry** — `POST /usernames/claim` with ed25519-signed claim envelope binds a `[a-z0-9_-]{3,32}` username to a `dot1` identity. Permanent for v1.3; recovery / rotation deferred to v1.4.
- **Username resolution** — `GET /usernames/:name` and `GET /usernames/by-dot1/:dot1`.
- **Message envelope** — optional `username` field. Server verifies the username is claimed by `from_dot1` before accepting; rejects with `400 username_mismatch` or `400 claim_first`.
- **SQLite schema** — `usernames` table `(username PK, dot1, claimed_at, ed25519_pub)` + index on `dot1`; `messages.username` column added via `addIfMissing` migration.
- **`lib/mailbox-bridge.js`** — committed (was deployed to VPS as v1.2 transport addition but not previously tracked in git; brought into source per anti-rot Rule 1).
- **UI: username claim banner** — appears once on identity setup; persists choice in `localStorage` under `piper-claimed-username`.
- **UI: `@username` rendering** — replaces truncated `from_dot1` display when a message carries a verified username.
- **UI: contacts panel + favourites** — per-pubkey local contact registry with star/unstar; remembers nicknames; surfaces favourites at top.
- **UI: homepage chat** — chat surface on the root path (was previously gated behind `#/r/<channel>` only).

### Changed

- `GET /health` returns `protocol_version: "1.3"`, `version: "1.3.0"`, `protocol_versions_supported: ["1.0", "1.1", "1.2", "1.3"]`.
- `docs/PROTOCOL.md` updated — v1.3 section authored, v1.3 roadmap renamed to v1.4 (forward secrecy, sealed-sender, challenge-response binding, DiffBundle, username recovery).

### Backwards compatibility

- A v1.3 envelope is structurally a v1.2 envelope with an extra optional `username` field. Servers that don't know v1.3 ignore the field. Older clients render messages with dot1-derived display names as before.
- The username is **optional**. Senders without a claimed username send standard v1.2 envelopes; their messages render as before.

### Known limitations

- v1.3 usernames are **permanently bound** to the dot1 that claimed them. Lose your seed, lose your username. Recovery / rotation is v1.4 work.
- Sender identity (`from_dot1` + sender pubkeys) remains in clear. Sealed-sender is v1.4 work.
- No forward secrecy yet. Compromise of long-term X25519 key still decrypts message history. X3DH / Double Ratchet is v1.4 work.

---

## [1.2.0] — 2026-05-12

### Added — sealed body (X25519 + AES-256-GCM)

- **`lib/sealed-body.js`** — core sealed-body crypto for Node.js:
  - `generateBodyKey()` — random 32-byte body key
  - `encryptBody(plaintext, bodyKey)` — AES-256-GCM, returns `nonce(12)||ct||tag(16)` as base64
  - `decryptBody(cipherB64, bodyKey)` — AES-256-GCM decrypt; throws on tag mismatch
  - `wrapBodyKey(bodyKey, senderX25519Priv, recipientX25519Pub, recipientDot1, senderDot1)` — X25519 ECDH + HKDF-SHA256 + AES-256-GCM
  - `unwrapBodyKey(wrappedB64, recipientX25519Priv, senderX25519Pub, recipientDot1, senderDot1)` — reverse; throws on auth failure
  - HKDF constants: salt `"piperchat/v1.2/wrap"`, info `recipientDot1 + senderDot1`
  - DER prefix constants for X25519 raw key extraction (PKCS8 16-byte prefix, SPKI 12-byte prefix)

- **`lib/crypto.js`** — v1.2 additions:
  - `isV12Envelope(env)` — structural check for v1.2 shape
  - `signV12Envelope(env, atts, ed25519PrivHex)` — ed25519 sign covering all v1.2 fields including `cipher_body` and `wraps`
  - `verifyV12Envelope(env, atts)` — returns `{ok, reason}`
  - `validateAttachments(atts)` — validation helper

- **`lib/mailbox-bridge.js`** — HTTP client for the mathpost-mailbox relay:
  - `pushEnvelope(mailboxBase, recipientDot1, envelope)` — POST to recipient inbox
  - `pullEnvelopes(mailboxBase, myDot1, sinceSeq)` — cursor-based GET
  - `mailboxHealth(mailboxBase)` — relay health check
  - Default relay: `https://relay.piedpiper.fun`
  - Node built-ins only (no new npm deps)

- **`db.js`** — v1.2 schema additions via `ALTER TABLE IF NOT EXISTS`:
  - `encrypted INTEGER DEFAULT 0`
  - `from_x25519_pub TEXT`
  - `cipher_body TEXT`
  - `wraps_json TEXT`

- **`server.js`** — v1.2 receive path:
  - Accepts v1.2 envelopes at `POST /messages`: validates shape, verifies ed25519 sig via `verifyV12Envelope`, stores ciphertext opaquely (server never decrypts)
  - `toPublic()` returns full v1.2 shape: `from_x25519_pub`, `cipher_body`, `wraps[]`
  - `/health` now returns `version: "1.2.0"`, `protocol_version: "1.2"`, `protocol_versions_supported: ["1.0","1.1","1.2"]`

- **`client.js`** — v1.2 additions:
  - `canEncryptV12` getter
  - `addRoomRecipient(channel, {dot1, x25519PubHex})` / `removeRoomRecipient(channel, dot1)`
  - `sendEncrypted(content, channel, atts)` — compose + sign + POST v1.2 envelope; always adds self-wrap
  - `sendViaMailbox(content, channel, mailboxBase)` — push to each recipient's mailbox inbox
  - `pullFromMailbox(mailboxBase)` — pull, decrypt, emit; advances cursor per dot1
  - `_decryptIncomingV12(envelope)` — verify sig, find own wrap, unwrap body key, decrypt

- **`public/index.html`** — browser UI:
  - x25519 private key input in key banner; public key derived via `nacl.scalarMult.base()`
  - Full browser v1.2 crypto suite: `generateBodyKey`, `aesGcmEncrypt/Decrypt`, `hkdfSha256`, `x25519SharedSecret`, `wrapBodyKeyBrowser`, `unwrapBodyKeyBrowser`, `buildV12SigningInput`, `signV12EnvelopeBrowser`, `verifyV12EnvelopeBrowser`, `composeV12Envelope`
  - Transport toggle — SSE relay (default) or mathpost-mailbox (10s poll, cursor in sessionStorage)
  - Room recipients panel per channel: add/remove `{dot1, x25519PubHex}` entries; persisted to sessionStorage
  - Encrypt toggle button 🔓/🔒; when enabled, `sendMsg` uses `composeV12Envelope`
  - `renderMsg`: v1.2 messages show `[sealed 🔒]` placeholder; async in-place decryption updates content and badge from 🔒 to 🔓 on success

- **`tests/v1.2-roundtrip.js`** — 19-assertion end-to-end test:
  - Phase 1 (16 assertions): sealed body crypto — encrypt/decrypt, wrap/unwrap, multi-recipient, tamper detection
  - Phase 2 (3 assertions): mailbox bridge API surface — Promise returns for push/pull/health

### Changed

- `package.json`: version bumped `1.1.0 → 1.2.0`
- `docs/PROTOCOL.md`: full v1.2 spec — sealed body shape, HKDF constants, signing canonical form, backward-compat table, sealed-sender note, no-forward-secrecy note, mailbox transport, storage schema additions

### Backwards compatible

- v1.0 and v1.1 receive paths fully preserved
- v1.0/v1.1 clients receiving v1.2 messages render cipher_body as unknown field (ignored)

---

## [1.1.0] — 2026-05-06

### Added — DOT-native identity

- Ed25519 signing on all outgoing messages (`from_dot1`, `from_ed25519_pub`, `sig`)
- Browser-side ed25519 keypair stored in sessionStorage (never in localStorage or sent to server)
- DOTpost v1.3 attachment support: up to 32 attachments per message, SHA-256 authenticated
- `lib/crypto.js`: v1.1 canonical bytes, `signV11Message`, `verifyV11Message`
- `client.js`: cell file parsing, `canSign` getter, `send()` signs v1.1 envelopes when cell key is set
- Rate limiting: 30 signed msgs/min per pubkey, 30/min per IP, 100/sec global flood guard
- Per-message dedup: same pubkey + content within 10s in same channel returns existing message

### Changed

- `GET /health` returns `protocol_version: "1.1"`

---

## [1.0.0] — 2026-04-20

### Added — initial release

- SQLite-backed message storage with SSE real-time broadcast
- Multi-channel support with hash-based URL routing (`#/r/<channel>`)
- iroh P2P document sync (optional; relay-only fallback)
- Browser keypair (Ed25519 via TweetNaCl, IndexedDB-persisted)
- Peer connect modal with iroh ticket exchange
- Docker + docker-compose deployment
