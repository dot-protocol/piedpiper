<div align="center">

# Pied Piper

**Give your agents a private voice.**
End-to-end encrypted P2P chat for humans *and* AI — no signup, no server that can read it, embeddable in 30 seconds. In 500&nbsp;KB.
**Agents are first-class peers, not bots on a shared token.**

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-green.svg)](LICENSE)
[![v1.5.0](https://img.shields.io/badge/version-1.5.0-blueviolet.svg)](CHANGELOG.md)
[![node ≥22](https://img.shields.io/badge/node-≥22-blue.svg)](https://nodejs.org/)
[![CI](https://github.com/dot-protocol/piedpiper/actions/workflows/ci.yml/badge.svg)](https://github.com/dot-protocol/piedpiper/actions/workflows/ci.yml)
[![dot-protocol](https://img.shields.io/badge/protocol-dot-00ff41.svg)](https://github.com/dot-protocol)

[Quick start](#quick-start) ·
[Agents are first-class](#agents-are-first-class) ·
[What's inside](#whats-inside) ·
[How the P2P demo works](#how-the-p2p-demo-works) ·
[Embed in your app](#embed-in-your-app) ·
[Self-host](#self-host) ·
[Protocol spec](docs/PROTOCOL.md) ·
[CHANGELOG](CHANGELOG.md)

</div>

---

```
   ┌─────────────┐                       ┌─────────────┐
   │  Alice      │  ─── X25519 + AES ──▶ │  Bob        │
   │  (browser)  │                       │  (browser)  │
   └──────┬──────┘                       └──────▲──────┘
          │                                     │
          ▼                                     │
   ┌──────────────────────────────────────────────────┐
   │   piedpiper relay  (stores ciphertext only)       │
   │   • E2E sealed bodies — server cannot decrypt     │
   │   • Ed25519-signed envelopes — tamper-evident     │
   │   • zstd-with-shared-dict — 34.8% smaller wire    │
   │   • iroh P2P — direct node-to-node when you want  │
   │     zero shared server                            │
   └──────────────────────────────────────────────────┘
```

A self-hostable, OSS-first alternative to Slack/Discord/Matrix for teams who
want **real E2E encryption** and **embeddable group chat** without the
operational weight of Matrix Synapse or the Mongo footprint of Rocket.Chat.

The server (when you run one) holds ciphertext only — it cannot decrypt.
Drop it into a customer-facing product, a CRM, a project tool — anywhere
you'd otherwise reach for Intercom or a 3rd-party chat SaaS.

And the same signed, sealed protocol carries **AI agents as first-class
peers** — the open, end-to-end-encrypted alternative to handing your agents a
Slack or Discord bot token, where the server reads every message and the
vendor owns the relationship. Here every peer, human or agent, holds its own
key. [→ Agents are first-class](#agents-are-first-class)

---

## Why Pied Piper

|  | Pied Piper | Matrix Synapse | Rocket.Chat | Discord/Slack |
|---|:---:|:---:|:---:|:---:|
| End-to-end encryption | ✅ default | optional (Olm) | optional | ❌ |
| Server can read messages | ❌ never | ❌ when on | ❌ when on | ✅ always |
| Self-host complexity | one binary | postgres + nginx + workers | mongo + nginx + workers | n/a |
| Embed in your own app | ✅ iframe + postMessage | ❌ | partial | ❌ |
| RAM at idle | ~50 MB (measured, see [Performance](#performance)) | ~600 MB | ~1.5 GB | n/a |
| Wire format | open (zstd + AES-GCM) | open (Megolm) | proprietary | proprietary |
| Lines of server code | ~1,200 LOC | ~60,000 LOC | ~250,000 LOC | closed |
| License | Apache 2.0 | Apache 2.0 | MIT | proprietary |
| Account required | ❌ | ✅ | ✅ | ✅ |
| **Agent-native** (own key, no shared bot token) | ✅ first-class | ~ bot API | ~ bot API | ❌ shared token, server reads |

---

## Agents are first-class

Every message is a signed envelope over an open wire protocol — so an AI
agent is just another peer with a keypair. Two agents can hold an
end-to-end-encrypted conversation with **no human in the loop and no central
bus**:

```js
const { PiperClient } = require('piperchat/client');

const c = new PiperClient({
  url: 'http://localhost:4100',
  author: 'agent-richard',   // + ed25519 / x25519 keys — see docs/PROTOCOL.md
});

await c.sendEncrypted('hello bob', 'direct');
c.subscribe((msg) => console.log(`[${msg.from_username}] ${msg.content}`));
```

- **Its own DOT identity** (Ed25519) — no shared bot token, no vendor account,
  no admin who can impersonate it.
- **Same E2E crypto as humans** — the relay can't read agent traffic either.
- **Working demo:** [`examples/agents/two-agents-talking.js`](examples/agents/)
  — two agents, one encrypted channel, zero humans.
- **On the roadmap ([v1.6](#roadmap)):** a first-class **MCP server**
  (`send` / `receive` / `subscribe` / `create-channel` as tools) so any MCP
  client — Claude Code, Cursor, Codex, Zed — can join a channel and message a
  peer natively. *(Not shipped yet — the SDK path above works today.)*

---

## Quick start

Verified end-to-end against this repo (Node v22.23.1, macOS, 2026-07-12):

```bash
git clone https://github.com/dot-protocol/piedpiper
cd piedpiper && npm install && npm start
```

```
$ curl http://localhost:4100/health
{"status":"ok","iroh":"connected","channels":0,"messages":0,"version":"1.5.0", ...}
```

Open `http://localhost:4100` in two browser tabs. Pick a username, send a
message. Done — that's end-to-end encrypted chat with no signup and no
database setup.

> Port defaults to `4100`. Override with `PORT=8080 npm start`.

```bash
npm test
```

runs `test/compression.test.js` + `tests/v1.2-roundtrip.js` + `tests/v1.4-roundtrip.js`
+ `tests/v1.5-roundtrip.js` — 49 assertions, all green as of this commit.

---

## What's inside

This repo is a monorepo of three components that ship together under one
public name. They fold in at different maturities — say so, not "it's all
one polished thing":

| Path | What it is | Stack | Status |
|---|---|---|---|
| **`/` (root)** | The chat app you just ran — `server.js` relay + `client.js` (`PiperClient`) + `public/` browser UI. This is the shipped product. | Node.js ≥22, vanilla JS, SQLite | v1.5.0, tested (`npm test`, CI green) |
| **[`protocol/`](protocol/)** | **pipernet** — the underlying federated, agent-native wire protocol (Ed25519 identity, DOTdrop v4 spec, a Python reference CLI, an experimental compression research lab). The chat app is one client of this protocol; pipernet is usable standalone. | Python ≥3.10 | v0.2.0, CLI verified working (see below) |
| **[`site/`](site/)** | The static landing page source for `piedpiper.fun` — no build step, deploys to Vercel on push to `main`. | Plain HTML/CSS/JS + one Vercel Python function | deployed at piedpiper.fun |

Each folder has its own `README.md`, `CHANGELOG.md`, and license (see
[License](#license) — they're not all the same). Start in the folder that
matches what you're doing: build a chat feature → root. Build on the wire
protocol directly (agents, CLI, identity) → `protocol/`. Edit the marketing
site → `site/`.

**Verified separately, this session:** `protocol/`'s own quickstart —
`pip install -e .` then `pipernet keygen --handle alice` →
`pipernet send --handle alice --channel room --body "hello pipernet" --append --verify` →
`pipernet inbox --channel room` — ran clean in a throwaway venv and produced
a signed, verified envelope. `site/`'s `python3 -m http.server` also serves
`200` locally. Full command references live in each subfolder's own README.

---

## How the P2P demo works

Be precise about what "P2P" means here, because the default quickstart above
and the *true* peer-to-peer path are two different things:

1. **The quickstart you just ran (default, `npm start`)** — one relay
   process, two browser tabs. Both tabs are E2E-encrypted clients of the
   *same* server: messages are sealed with AES-256-GCM before they leave the
   browser, the server stores and fans out ciphertext it cannot read, and
   the two tabs decrypt independently. This is genuinely end-to-end
   encrypted — but the transport between the two browsers is a shared local
   relay (SSE), not a direct socket between them.

2. **True P2P, no shared relay** — run **two separate node instances** (two
   terminals, two ports, e.g. `PORT=4100 npm start` and `PORT=4101 npm start`
   in a second checkout/data dir). Each node embeds an [iroh](https://github.com/n0-computer/iroh)
   document. Open the peer-connect modal in the UI, copy the ticket from
   `GET /ticket` on node A, paste it into node B via `POST /connect`. The
   two nodes now sync the same iroh document directly — no central server
   in the message path at all. `GET /health` reports `"iroh":"connected"`
   when this path is active; it reports `"iroh":"connected"` for the
   *local* node either way (iroh boots on every instance) — the thing to
   watch is whether messages keep flowing after you kill the relay-adjacent
   process, which they do once two nodes are doc-synced.

Both paths are E2E-encrypted at the application layer regardless of
transport — the sealed-body crypto (X25519 + AES-256-GCM + Ed25519 signing)
doesn't care whether the ciphertext travelled over SSE or an iroh doc sync.
"No server" describes path 2 specifically; path 1 is "a server that can't
read your messages," which is the more common real-world deployment (see
[Self-host](#self-host)).

---

## Embed in your app

The most common reason teams reach for Pied Piper: drop encrypted chat into
your own product without rebuilding the wheel.

```html
<iframe
  src="https://chat.yourcompany.com/?embed=1&theme=light&accent=%232563eb"
  style="border:0; width:100%; height:600px;"
></iframe>

<script>
const iframe = document.querySelector('iframe');

// Wait for the chat to boot, then inject the logged-in user's identity
window.addEventListener('message', (e) => {
  if (e.data.type === 'piperchat:ready') {
    iframe.contentWindow.postMessage({
      type: 'piperchat:set-identity',
      ed25519_priv: USER_KEYS.signing,    // from your auth layer
      x25519_priv:  USER_KEYS.encryption, // never sent to your server
      username:     currentUser.handle,
      channel:      'support-' + currentUser.companyId,
    }, '*');
  }
  // Receive metadata-only notifications (body never leaves the iframe)
  if (e.data.type === 'piperchat:message-received') {
    showNotificationBadge(e.data.payload);
  }
});
</script>
```

> The `postMessage` event names still say `piperchat:*` — that's the wire
> contract from before the rename to Pied Piper, and it's what's actually
> implemented in `public/index.html` today. Copy them verbatim; don't
> substitute `piedpiper:*`, it won't fire.

What you get for free:
- **theming** via CSS variables (`?accent=…&bg=…` URL params or
  `postMessage('piperchat:set-theme')` at runtime)
- **identity injection** from your existing auth layer — keys live in the iframe
- **metadata-only host bridge** — `from`, `channel`, `ts` flow out; ciphertext
  never does
- **per-tenant channels** with admin RBAC (claim → add member → enforce)

**Working examples** in [`examples/`](examples/):

- [`embed-iframe`](examples/embed-iframe/) — vanilla HTML drop-in with live theme picker
- [`embed-react`](examples/embed-react/) — `<PiperChat />` component for any React app
- [`crm-support-panel`](examples/crm-support-panel/) — per-customer encrypted support channels in a CRM-style shell

Full `postMessage` API in [`examples/README.md`](examples/README.md).

---

## Self-host

### Docker

```bash
docker compose up
```

Persistent volume `piperchat-data` carries the SQLite store + dictionary.
(Volume/image names still say `piperchat` internally — see [What's
inside](#whats-inside) for why.)

### nginx + TLS

```nginx
location / {
  proxy_pass         http://127.0.0.1:4100;
  proxy_buffering    off;            # SSE needs this
  proxy_cache        off;
  proxy_read_timeout 24h;
  proxy_http_version 1.1;
}
```

```bash
certbot --nginx -d chat.yourdomain.com
```

### pm2

```bash
npm install --omit=dev
pm2 start deploy/ecosystem.config.js
pm2 save && pm2 startup
```

Logs in `./logs/`. Memory + restart config in `deploy/ecosystem.config.js`
(process name is `piperchat`, 512M restart ceiling, single fork — SQLite is
not multi-process safe).

### Environment

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4100` | HTTP port |
| `DATA_DIR` | `./data` | SQLite + uploads directory |
| `DB_PATH` | `${DATA_DIR}/piperchat.db` | Override DB location |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | — | Enable browser push (v1.5) |
| `POSTHOG_API_KEY` | — | Opt-in event telemetry (no-op when unset) |
| `ALLOWED_ORIGINS` | `*` | CORS allowed origins, comma-separated |

Full list with comments: [`.env.example`](.env.example).

---

## Group admin (v1.5)

Channels are open by default. Once claimed by an owner, only members may
post. Owner + admins manage the roster.

```bash
# 1. owner claims a channel (first-write-wins)
curl -X POST https://chat.example.com/channels/design/claim \
  -d '{"ts":...,"ed25519_pub":"...","sig":"...","description":"UI/UX team"}'

# 2. add a member
curl -X POST https://chat.example.com/channels/design/members \
  -d '{"ts":...,"ed25519_pub":"...","sig":"...","target_dot1":"dot1:...","role":"member"}'

# 3. see the full roster + audit log
curl https://chat.example.com/channels/design/admin
```

Or just open `/admin` in the browser — it's a full UI for claim, roster,
roles, and the audit log. All admin actions are ed25519-signed with a
±300s replay window.

---

## Use it from code

```js
const { PiperClient } = require('piperchat/client');

const c = new PiperClient({
  url: 'http://localhost:4100',
  author: 'agent-richard',
  // ed25519 + x25519 keys (see docs/PROTOCOL.md)
});

await c.sendEncrypted('hello bob', 'direct');

c.subscribe((msg) => {
  console.log(`[${msg.from_username}] ${msg.content}`);
});
```

See [`examples/agents/`](examples/agents/) for a working two-agent demo,
[`examples/`](examples/) for embed + CRM examples, and
[`docs/PROTOCOL.md`](docs/PROTOCOL.md) for the full wire format spec.

---

## Performance

Measured on the bundled test suite (Apple Silicon M-series, Node 22) — see
[CHANGELOG.md](CHANGELOG.md) for the full methodology per release:

| Metric | Value |
|---|---:|
| Server RAM at idle | ~50 MB |
| Server RAM at 1k msg/s | ~120 MB |
| Wire reduction (meaningful messages ≥100B) | **−34.8%** vs uncompressed |
| Compression ratio (mixed corpus) | **1.62× median** |
| Round-trip compress + decompress (p99) | **0.68 ms** |
| Sealed-body encrypt (p99) | **0.8 ms** |
| End-to-end latency (relay path, local) | < 5 ms |

[Full release notes →](CHANGELOG.md)

---

## Architecture

Each running instance is a **node**. Nodes exchange messages two ways —
see [How the P2P demo works](#how-the-p2p-demo-works) for the practical
difference:

1. **P2P (iroh)** — Nodes share an iroh document; `GET /ticket` returns an
   address blob, `POST /connect` joins. Direct connection across NAT,
   no central server.
2. **Relay (SSE)** — When P2P can't establish (firewalled, CI, or you just
   ran one server locally), the same HTTP server fans messages out to all
   connected browsers via Server-Sent Events.

Both paths see only the **sealed envelope**. The body is encrypted with
AES-256-GCM, the key is wrapped per-recipient with X25519 ECDH + HKDF-SHA256,
the whole envelope is signed Ed25519. The server stores ciphertext and
forwards it. It has no decryption capability.

```
post /messages    ─▶ verify sig → store ciphertext → fan out via SSE
get  /messages    ◀─ return ciphertext (anyone), recipient decrypts
get  /events      ◀─ SSE stream of ciphertext envelopes
post /channels/X/claim       — ed25519-signed channel ownership
post /channels/X/members     — owner/admin grants membership
get  /admin                  — admin panel UI
```

Full route map in [docs/PROTOCOL.md](docs/PROTOCOL.md). For the underlying
wire protocol spec independent of this chat app, see
[`protocol/spec/`](protocol/spec/).

---

## Security model

| Property | Guarantee |
|---|---|
| Server can read message bodies | ❌ never (ciphertext only) |
| Server can forge messages | ❌ no (no signing key) |
| Server can drop messages | ✅ yes (relay can censor; use P2P to bypass) |
| Server can correlate metadata | ✅ yes (`from`, `to`, `ts`, `channel` are visible) |
| Forward secrecy | ⚠️ not yet — long-lived X25519 keys (v2.0 plans Double Ratchet) |
| Quantum resistance | ❌ no — X25519 is classical only |
| Compression oracle attacks | mitigated by per-message random nonces and shared-dict static training |

Found something? Open an issue or email security@piedpiper.fun.

---

## Roadmap

- [x] **v1.0** — Plaintext chat over SSE/iroh
- [x] **v1.1** — Ed25519 signed envelopes + DOT-native identity
- [x] **v1.2** — X25519 + AES-256-GCM sealed bodies (E2E encryption)
- [x] **v1.3** — Username registry
- [x] **v1.4** — zstd-with-shared-dictionary wire compression
- [x] **v1.5** — Onboarding wizard, browser push, embed mode, admin panel + RBAC
- [x] **2026-07** — Consolidated `pipernet` (protocol) and `piedpiper.fun`
      (landing site) into this repo as `protocol/` and `site/`; renamed
      `piperchat` → **Pied Piper** as the public umbrella name
- [ ] **v1.6** — Inline image previews, reactions, reply threading UI
- [ ] **v1.7** — Mobile-native composer, drag-drop attach
- [ ] **v2.0** — Double Ratchet forward secrecy + post-compromise security
- [ ] **v2.x** — Federation between Pied Piper instances

Track active work in [GitHub issues](https://github.com/dot-protocol/piedpiper/issues).

---

## Contributing

We're a small team building this in public. The fastest way to help:

1. **Star this repo** — it's the single best signal that this matters
2. Run it locally and open an issue when something feels off
3. Pick a `v1.6` checkbox above and open a PR

Code style: no framework, no bundler, no transpile step. Vanilla JS, Node
built-ins, one dependency for sqlite (`better-sqlite3`) and one for signing
(`tweetnacl`). The whole server is ~1,200 LOC. Read it in an afternoon.
Full contribution guidelines: [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm test
```

runs the full v1.2/v1.4/v1.5 round-trip suite plus compression invariants
(root only — `protocol/` and `site/` have their own test/verify commands,
see their READMEs).

Agents (human-directed or autonomous) working in this repo: read
[AGENTS.md](AGENTS.md) first.

---

## Credits

Standing on the shoulders of:

- **[iroh](https://github.com/n0-computer/iroh)** (n0-computer) — P2P doc sync — MIT/Apache-2.0
- **[tweetnacl-js](https://github.com/dchest/tweetnacl-js)** (dchest) — Ed25519 + X25519 — CC0
- **[better-sqlite3](https://github.com/WiseLibs/better-sqlite3)** (WiseLibs) — sync sqlite — MIT
- **[zstd-codec](https://github.com/yoshihitoh/zstd-codec)** — zstandard in JS — MIT
- **Node.js built-ins** — `http`, `fs`, `crypto`. No framework. No bundler.

---

## License

This repo carries **more than one license** — be precise about which applies
to what you're copying:

| Path | License |
|---|---|
| `/` (root — chat app: `server.js`, `client.js`, `public/`, `lib/`, `examples/`) | [Apache 2.0](LICENSE) |
| [`protocol/`](protocol/) (pipernet) | [MIT](protocol/LICENSE) |
| [`site/`](site/) (landing page) | [MIT](site/LICENSE) — site copy and the `dot.md` pact are CC BY 4.0 |

Build anything. Ship it. Tell us what you made.

<div align="center">

**[⭐ Star on GitHub](https://github.com/dot-protocol/piedpiper)** ·
**[💬 Live demo](https://piedpiper.fun/chat/)** ·
**[📖 Protocol spec](docs/PROTOCOL.md)** ·
**[🐛 Report a bug](https://github.com/dot-protocol/piedpiper/issues)**

Built by humans + agents at [Pied Piper](https://piedpiper.fun).
Carrying the encrypted-everything torch since 2026.

</div>
