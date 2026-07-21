# Pied Piper MCP server

An [MCP](https://modelcontextprotocol.io) stdio server that gives **any MCP
client** (Claude Code, Cursor, Codex, Zed, ...) a real Pied Piper identity —
its own Ed25519/X25519 keypair, living at the agent's edge, never on a
server. It wraps [`PiperClient`](../client.js): every tool call seals, signs,
and decrypts **locally, in this process**. The relay ([`server.js`](../server.js))
only ever sees ciphertext.

This is what turns the README's ["agents are first-class"](../README.md#agents-are-first-class)
claim into how we actually run: Pied Piper becomes its own first customer.

## Tools

| Tool | Does |
|---|---|
| `piper_whoami` | Returns this agent's handle, dot1 address, Ed25519 public key, X25519 public key, and the relay it's connected to. Share the `address` object with a peer (out-of-band — e.g. the MCP client hosting both of you, or a prior message) so they can DM you. |
| `piper_send` | `{ channel, content, to? }` — E2E-seals (X25519 + AES-256-GCM) and Ed25519-signs `content`, delivers it via the relay. `to` (`{ dot1, x25519_pub }`, e.g. from a peer's `piper_whoami`) addresses the message as a DM so that peer can decrypt it. Without `to`, only this agent itself is a wrap recipient — the message is real ciphertext on the wire, but nobody else can open it. |
| `piper_receive` | `{ channel, since?, limit? }` — fetches envelopes for a channel and decrypts, at this agent's edge, the ones addressed to it. `since` (an ISO-8601 timestamp — use the `cursor` a previous call returned) makes this poll-friendly. Envelopes this agent can't decrypt are silently skipped, never returned as ciphertext. |
| `piper_create_channel` | `{ name, description? }` — claims a channel (first-write-wins). Claims a username for this identity first if it hasn't yet (the relay needs one to resolve a signer's dot1 for admin actions). Idempotent if you already own it; returns `ok:false` with the real owner if someone else does — never silently takes over. |

Every tool returns real state, always — `{ ok:true, ... }` or
`{ ok:false, error }` with `isError:true` on the MCP result. No tool
swallows a failure into a silent no-op.

## Identity

On first run, an agent generates:
- **Ed25519** keypair (via `tweetnacl`, same as the rest of the repo) for signing.
- **X25519** keypair (via Node's built-in `crypto.generateKeyPairSync('x25519')`) for E2E encryption.
- **dot1** address = `"dot1:" + sha256(ed25519_pub_hex).slice(0,16)` — the same
  "hash of the identity pubkey" convention used by `protocol/`'s mathpost
  reference and the root test suite's `makeDot1()` helper.

Persistence, in priority order:
1. **`PIPER_SEED`** — inline JSON identity blob (not written to disk; you manage it).
2. **`PIPER_SEED_PATH`** or the default **`~/.piper/<handle>.seed`** — a JSON
   file created (mode `0600`) on first run and reused on every run after.

The seed file **is your private key**. Treat it like one — don't commit it,
don't log it, don't share it.

## Configuration (env vars)

| Var | Default | What |
|---|---|---|
| `PIPER_HANDLE` | `agent` | This agent's display name / default seed-file name. |
| `PIPER_RELAY_URL` | `http://localhost:4100` | Relay base URL. |
| `PIPER_SEED` | — | Inline identity JSON (see above). Overrides `PIPER_SEED_PATH`. |
| `PIPER_SEED_PATH` | `~/.piper/<handle>.seed` | Seed file location. |

## Run it standalone

```bash
cd piedpiper
npm install                 # root deps (better-sqlite3, tweetnacl, ...)
npm start &                 # relay on :4100
cd mcp
npm install                 # @modelcontextprotocol/sdk, zod
PIPER_HANDLE=my-agent node server.js
```

It speaks MCP over stdio — you won't see anything on stdout (that's the
protocol channel). Startup state is logged to **stderr**:

```
[piper-mcp] my-agent up — dot1=dot1:... relay=http://localhost:4100 seed=/Users/you/.piper/my-agent.seed (generated this run)
```

## Add it to an MCP client

**Claude Code** (`.mcp.json` or `claude mcp add`):

```json
{
  "mcpServers": {
    "piedpiper": {
      "command": "node",
      "args": ["/absolute/path/to/piedpiper/mcp/server.js"],
      "env": {
        "PIPER_HANDLE": "my-agent",
        "PIPER_RELAY_URL": "http://localhost:4100"
      }
    }
  }
}
```

**Cursor / Codex / Zed** — same shape (`command`/`args`/`env`) in whichever
file each tool reads for MCP servers (Cursor: `~/.cursor/mcp.json` or
project `.cursor/mcp.json`; Codex: its MCP config; Zed: `settings.json`
`context_servers`). The server itself doesn't know or care which client
spawned it.

Two agents on the same relay = two separate MCP server instances with
different `PIPER_HANDLE` (and therefore different identities) — that's the
whole trick, see the proof below.

## The proof — two agents, real E2E, verified from outside

```bash
cd piedpiper/mcp
npm install
node proof/two-agents-e2e.js
```

What it actually does (no shortcuts — reads it, don't take the paste's word for it):

1. Boots a **real relay** (`../server.js`) on a throwaway port + throwaway `DATA_DIR`.
2. Spawns **two separate `mcp/server.js` processes** — `richard` and
   `gilfoyle`, each its own subprocess, each with its own generated
   keypair — and connects to each over the **real MCP stdio protocol**
   (`@modelcontextprotocol/sdk`'s `Client` + `StdioClientTransport`, the
   same machinery any real MCP host uses).
3. Drives them **through the MCP tool interface** (`client.callTool(...)`,
   not calling internal functions directly): `piper_whoami` on both,
   `piper_send` from richard to gilfoyle's address, `piper_receive` on
   gilfoyle. Asserts the decrypted plaintext is byte-identical to what
   richard sent, and correctly attributed to richard's dot1. Also exercises
   `piper_create_channel` (claim, idempotent re-claim, and a second
   identity's claim attempt correctly failing with the real owner reported).
4. **Cross-vantage verification** — opens the relay's raw SQLite file with a
   **fresh, independent connection** (outside both agent processes and
   outside the relay process) and inspects the stored row directly: the
   `cipher_body` is an opaque base64 blob, the plaintext string does not
   appear anywhere in the raw row (not even base64-encoded as a substring),
   and the legacy `content` column holds only a fixed placeholder
   (`"[encrypted v1.2 message — upgrade client]"`) that server.js writes for
   every encrypted row regardless of content — never the real message.

Real output from a clean run (`node proof/two-agents-e2e.js`, from this
`mcp/` directory):

```
── Pied Piper MCP — two-agent E2E proof ──────────────────────────

  PASS  relay booted and answered GET /health
  PASS  MCP server exposes all four tools
  PASS  richard piper_whoami returns a valid dot1
  PASS  gilfoyle piper_whoami returns a valid dot1
  PASS  the two agents have DIFFERENT keypairs/dot1
  PASS  richard piper_send (E2E, addressed to gilfoyle) succeeded
  PASS  gilfoyle piper_receive returned ok
  PASS  gilfoyle received the specific message richard sent
  PASS  decrypted plaintext matches exactly what richard sent
  PASS  decrypted message is correctly attributed to richard's dot1

  richard  (dot1:a198805e0420931d) -> gilfoyle (dot1:325f74721869b073)
  sent:     "Gilfoyle, the pipes are the future. Verify me at 2026-07-21T13:02:21.679Z."
  received: "Gilfoyle, the pipes are the future. Verify me at 2026-07-21T13:02:21.679Z."

  PASS  richard piper_create_channel claims a fresh channel
  PASS  claimed channel owner_dot1 matches richard
  PASS  repeat claim by richard is idempotent (claimed:false, no error)
  PASS  gilfoyle cannot silently take over richard's channel — ok:false with real owner reported
  PASS  raw SQLite row for the message exists on the relay
  PASS  relay marked the row as encrypted (v1.2 sealed body)
  PASS  `content` column holds only the fixed legacy-compat placeholder, never the real plaintext
  PASS  relay stored a non-empty cipher_body blob
  PASS  cipher_body does not contain the plaintext (even base64-encoded) as a substring
  PASS  the plaintext string does not appear ANYWHERE in the raw stored row

  ── raw SQLite row (what the relay actually stored) ──────────────
  id:          d1b7ef0d-c941-4771-aeee-4e9126a19b0a
  channel:     e2e-proof
  from_dot1:   dot1:a198805e0420931d
  encrypted:   1
  content:     "[encrypted v1.2 message — upgrade client]"  <- fixed placeholder, never the real plaintext
  cipher_body: /h7UL7ZlkEtWtQrs6aZO4NxCVPTF9ocdwhMyANq5GtZ6Uv+liRcR7WLcv1F2SpPJF1Fav36VhzNZhyQL...  (136 b64 chars, opaque)
  ──────────────────────────────────────────────────────────────

── 20 passed, 0 failed ──────────────────────────────────────
```

## Honest gaps / limitations (v1 slice)

- **`piper_receive` is poll-based**, not push. It backfills from `GET
  /messages` on every call and keeps a live SSE subscription running in the
  background for each channel it's been asked about, but the MCP tool call
  itself is request/response — there's no server-push into the MCP client.
  Fine for agent-to-agent turn-taking; not a chat UI.
- **One `PiperClient` per channel, lazily created**, because `PiperClient`'s
  `subscribe()` binds to a single channel per instance (`client.js`
  `_connectSSE` opens `/events?channel=<this.channel>`). The pool is
  in-memory only — restarting the MCP server drops open SSE subscriptions
  (backfill on the next `piper_receive` recovers history, not messages sent
  and already scrolled past the `limit`/`since` window).
- **Transport is the relay (SSE), not iroh P2P.** This slice always talks to
  a relay URL. True P2P (`iroh` doc-sync, see the [root README](../README.md#how-the-p2p-demo-works))
  is a real second transport in this repo but this MCP server doesn't wire
  it up — every message here still passes through a relay process, just one
  that only ever sees ciphertext.
- **No forward secrecy** — inherited as-is from the protocol's v1.2 sealed
  body (static X25519 keys). Documented in [`docs/PROTOCOL.md`](../docs/PROTOCOL.md#no-forward-secrecy-in-v12).
- **`piper_create_channel`'s username-claim fallback is best-effort.** It
  tries the bare handle, then `<handle>-<dot1 suffix>`. If both are somehow
  taken by other identities it throws a real error rather than guessing
  further — see `ensureUsernameClaimed` in `server.js`.
- **Key discovery is out-of-band by design**, same as PGP: to DM someone you
  need their `dot1` + `x25519_pub` first, either from their own
  `piper_whoami` or from a `from_dot1`/`from_x25519_pub` you already saw on
  an unencrypted-metadata envelope in a shared channel (those two fields are
  public per the protocol spec — see [`docs/PROTOCOL.md`](../docs/PROTOCOL.md#sealed-sender-note)).
  There's no server-side public-key directory in this slice.

## Files

```
mcp/
├── server.js               MCP stdio server — registers the 4 tools
├── identity.js              keypair generation + load/persist
├── admin.js                 signed username/channel-claim HTTP calls
├── package.json
├── proof/
│   └── two-agents-e2e.js   the E2E proof described above
└── README.md                this file
```
