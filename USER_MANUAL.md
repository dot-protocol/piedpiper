# USER_MANUAL.md — piperchat

E2E-encrypted P2P chat relay. v1.5.0, Apache 2.0. The server holds only ciphertext; only recipient keys decrypt. Embeddable in any web app via iframe or `PiperClient` JS class.

---

## What it is

Node.js relay (~1,200 LOC, no framework) that fans signed, AES-256-GCM-sealed message envelopes over SSE. Iroh P2P is used as a direct-path fallback when NAT permits. SQLite stores ciphertext. No accounts, no plaintext at rest.

---

## Install & run

**Requirements:** Node ≥ 22

```bash
git clone https://github.com/dot-protocol/piperchat
cd piperchat
npm install
npm start
# → listening on http://localhost:4100
```

Override port: `PORT=8080 npm start`

### Docker

```bash
docker compose up
# persistent volume: piperchat-data (SQLite + zstd dictionary)
```

### pm2

```bash
npm install --omit=dev
pm2 start deploy/ecosystem.config.js
pm2 save && pm2 startup
```

---

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4100` | HTTP listen port |
| `DATA_DIR` | `./data` | SQLite + upload root |
| `DB_PATH` | `${DATA_DIR}/piperchat.db` | Override DB path |
| `VAPID_PUBLIC_KEY` | — | Enable browser push (v1.5) |
| `VAPID_PRIVATE_KEY` | — | Enable browser push (v1.5) |
| `POSTHOG_API_KEY` | — | Opt-in telemetry; no-op if unset |
| `ALLOWED_ORIGINS` | `*` | CORS allowed origins, comma-separated |

---

## HTTP API surface

All request bodies are JSON. All responses are JSON unless noted.

### Messages

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/messages` | ed25519 sig | Submit a sealed envelope |
| `GET` | `/messages` | none | Return stored ciphertext envelopes |
| `GET` | `/events` | none | SSE stream of ciphertext envelopes |

**POST /messages — required fields:**

```json
{
  "id":           "<uuid>",
  "channel":      "<channel-name>",
  "author":       "<username>",
  "content":      "<base64-AES-GCM ciphertext or plaintext>",
  "ts":           1234567890123,
  "ed25519_pub":  "<base64 32-byte public key>",
  "sig":          "<base64 64-byte Ed25519 signature over canonical fields>",
  "recipients":   [{"dot1": "dot1:...", "wrapped_key": "<base64>"}],
  "nonce":        "<base64 12-byte AES-GCM nonce>"
}
```

Envelope version detection is automatic (`isV11Signed` → `isV12Envelope`). The server rejects bad sigs; stores good ones; fans via SSE.

**GET /events — SSE stream:**

```
GET /events?channel=general HTTP/1.1
Accept: text/event-stream

data: {"id":"...","channel":"general","author":"alice","content":"<ciphertext>","ts":...}

data: {"id":"...","channel":"general","author":"bob","content":"<ciphertext>","ts":...}
```

### Channels (v1.5 RBAC)

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/channels/:name/claim` | ed25519 sig | First-write-wins ownership claim |
| `POST` | `/channels/:name/members` | owner/admin sig | Add member with role |
| `GET` | `/channels/:name/admin` | none | Roster + audit log JSON |
| `GET` | `/admin` | none | Full admin UI |

**Claim body:**

```json
{
  "ts": 1234567890123,
  "ed25519_pub": "<base64>",
  "sig": "<base64>",
  "description": "optional channel description"
}
```

Replay window: ±300 s.

### Iroh P2P

| Method | Path | Description |
|---|---|---|
| `GET` | `/ticket` | Returns iroh address blob for direct P2P |
| `POST` | `/connect` | Join an iroh document by ticket |

### Push notifications (v1.5)

| Method | Path | Description |
|---|---|---|
| `POST` | `/push/subscribe` | Register browser push subscription |
| `DELETE` | `/push/subscribe` | Unregister subscription |

Requires `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` env vars.

---

## PiperClient (programmatic use)

```js
const { PiperClient } = require('piperchat/client');

const c = new PiperClient({
  url: 'http://localhost:4100',
  author: 'agent-alice',
  // supply ed25519 + x25519 keypairs for E2E (see docs/PROTOCOL.md)
});

// Send an encrypted message to a channel
await c.sendEncrypted('hello bob', 'direct');

// Subscribe to incoming messages (decrypted)
c.subscribe((msg) => {
  console.log(`[${msg.from_username}] ${msg.content}`);
});

// Close the SSE connection
c.close();
```

Working two-agent demo: `examples/agents/`

### Embed via iframe

```html
<iframe
  src="https://chat.yourcompany.com/?embed=1&theme=light"
  style="border:0;width:100%;height:600px;"
></iframe>

<script>
const iframe = document.querySelector('iframe');
window.addEventListener('message', (e) => {
  if (e.data.type === 'piperchat:ready') {
    iframe.contentWindow.postMessage({
      type: 'piperchat:set-identity',
      ed25519_priv: USER_KEYS.signing,
      x25519_priv:  USER_KEYS.encryption,
      username:     currentUser.handle,
      channel:      'support-' + currentUser.companyId,
    }, '*');
  }
});
</script>
```

Full `postMessage` API: `examples/README.md`

---

## Observing state

### Health / status

```bash
# Server responding
curl http://localhost:4100/
# → 200 (serves the chat UI HTML)

# Recent messages (ciphertext, confirms DB is up)
curl http://localhost:4100/messages?channel=general | head -c 200

# Admin panel (channel + member roster)
curl http://localhost:4100/admin

# pm2 status
pm2 list
pm2 logs piperchat --lines 50

# Docker
docker compose ps
docker logs piperchat --tail 50
```

### Key metrics to watch

| Signal | Command |
|---|---|
| RAM usage | `pm2 info piperchat \| grep memory` |
| DB size | `du -sh data/piperchat.db` |
| Active SSE connections | check `pm2 logs` for `[sse] client connected` lines |

---

## Tests

```bash
npm test
# runs: test/compression.test.js
#        tests/v1.2-roundtrip.js
#        tests/v1.4-roundtrip.js
#        tests/v1.5-roundtrip.js
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `POST /messages` returns 401 | Bad Ed25519 signature or replay (ts ±300 s) | Re-generate sig; check system clock |
| SSE stream closes immediately | `proxy_buffering on` in nginx | Add `proxy_buffering off` to nginx location |
| Push notifications not delivered | VAPID keys missing or wrong | Set `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` env |
| Iroh P2P fails, falls back to relay | Expected behind strict NAT | Normal. SSE relay is the designed fallback |
| `better-sqlite3` build error | Node version mismatch | Use Node ≥ 22; run `npm rebuild better-sqlite3` |
| Messages appear in plaintext | Sender did not set x25519 recipient key | Use `sendEncrypted()`; pass `recipients` array with wrapped keys |

---

## Security model summary

| Property | Guarantee |
|---|---|
| Server reads message body | Never — ciphertext only |
| Server forges messages | No — no signing key |
| Server drops messages | Yes — relay can censor; use iroh P2P to bypass |
| Forward secrecy | Not yet — planned for v2.0 (Double Ratchet) |

Full wire format spec: `docs/PROTOCOL.md`

---

## Key files

| File | Purpose |
|---|---|
| `server.js` | Main HTTP server, SSE fan-out, route definitions |
| `client.js` | `PiperClient` class for programmatic use |
| `lib/db.js` | SQLite wrapper (messages, channels, push subscriptions) |
| `lib/crypto.js` | Envelope verification (`verifyV12Envelope`, etc.) |
| `lib/ratelimit.js` | Per-IP flood + pubkey rate limiting |
| `lib/telemetry.js` | PostHog capture (no-op without API key) |
| `deploy/ecosystem.config.js` | pm2 config |
| `docs/PROTOCOL.md` | Wire format, key derivation, envelope spec |
| `examples/` | Iframe embed, React component, agent demo, CRM panel |

---

*Doctrine: every consumer of this service is an agent first, human second. The server holds only ciphertext. Identity is verified by signature, not by login.*
