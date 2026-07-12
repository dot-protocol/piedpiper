# AGENTS.md

Rules for AI agents (and humans skimming for the fast path) working in this
repo. Read this before touching code. It's short on purpose — if something's
missing, check the component's own README before guessing.

## What this repo is

A monorepo of three components shipped together under the public name
**Pied Piper**. They are not the same codebase glued together — each has its
own language, license, and test command. Don't assume a convention from one
folder applies to another.

| Path | Component | Language | License |
|---|---|---|---|
| `/` (root) | Chat app — `server.js` relay, `client.js` (`PiperClient`), `public/` browser UI | Node.js ≥22, vanilla JS | Apache-2.0 |
| `protocol/` | pipernet — the wire protocol spec + Python reference CLI + compression research lab | Python ≥3.10 | MIT |
| `site/` | piedpiper.fun landing page source | Static HTML/CSS/JS + one Vercel Python function | MIT |

`docs/`, `examples/`, `test/`, `tests/`, `tools/`, `lib/`, `deploy/` all
belong to the **root** chat app. `protocol/` and `site/` each carry their own
`docs/`, `tests/`, `examples/` — don't confuse the two trees.

## Build & test commands (verified working, 2026-07-12)

### Root — chat app

```bash
npm install
npm start                 # boots relay on :4100 (PORT=xxxx npm start to override)
npm run dev                # same, with --watch
npm test                   # test/compression.test.js + tests/v1.2/v1.4/v1.5-roundtrip.js
node --check server.js     # syntax-only check (what CI runs before the smoke test)
```

CI (`.github/workflows/ci.yml`) does: `npm install` → `node --check` on
`server.js`/`client.js`/`lib/*.js` → boot the server → curl `/health` →
POST an unsigned and a signed message → check `/channels`. Match that shape
if you're adding a smoke test.

### `protocol/` — pipernet

```bash
cd protocol
python3 -m venv .venv && source .venv/bin/activate
pip install -e .           # add ".[dot]" for the QR/dot-image extras
pipernet --help
pipernet keygen --handle alice
```

No single top-level `pytest` command was found and verified in this pass —
check `protocol/README.md` and `protocol/tools/` before assuming one. Don't
invent a test command that doesn't exist in the repo.

### `site/` — landing page

```bash
cd site
python3 -m http.server 4000   # any static server works; this one needs no deps
```

The `/api/compress` route is Vercel-only (Python serverless function) and
will 404 under a plain static server — that's expected locally, use
`vercel dev` if you need to exercise it.

## Conventions

- **Root: no framework, no bundler, no transpile step.** Plain Node.js
  CommonJS (`require`). If you're tempted to add a build step, don't — open
  an issue first. `server.js` is one file on purpose; don't split it up
  unless complexity genuinely demands it (see `CONTRIBUTING.md`).
- **Root dependencies are deliberately minimal**: `better-sqlite3` (storage),
  `tweetnacl` (Ed25519/X25519), `@number0/iroh` (P2P), `web-push` (browser
  push). New runtime deps need a real justification — "the feature cannot
  exist without them."
- **Wire-format changes are cross-cutting.** If you touch envelope shape,
  signing, or encryption in `lib/crypto.js` / `lib/sealed-body.js`, update
  `docs/PROTOCOL.md` in the same change. If you touch an HTTP endpoint,
  update the endpoint table there too.
- **`protocol/` is Python, stdlib + `cryptography` + `aiohttp`.** Follow
  whatever style is already in `protocol/cli/` — don't introduce a different
  formatter/linter config without checking `protocol/pyproject.toml` first.
- **`site/` has no build step by design.** Plain HTML files, one Python
  Vercel function. Don't introduce a bundler here either.
- **Data honesty**: this repo's whole pitch is "the server can't read your
  messages." Don't write a "convenience" feature that quietly moves
  plaintext through the server, and don't claim a number in a README that
  you haven't produced yourself (see `protocol/README.md`'s "nothing in this
  README is a number we have not produced" — that standard applies
  repo-wide).

## Naming — read this before you rename anything

The public name is **Pied Piper** ($PIPER, @dotpiedpiper, piedpiper.fun).
Internally, a lot of real, working code still says **`piperchat`**: the npm
package name (`@dotprotocol/piperchat`), the `PiperClient` class, the
`piperchat:*` `postMessage` event names, the pm2 process name, the Docker
volume name, the SQLite filename default. These are load-bearing wire
contracts and deploy config, not cosmetic — **do not rename them opportunistically
in a docs pass.** If you rename one, you must update every caller (client
UI, examples, deploy config, docs) in the same change and verify the app
still boots and passes `npm test`. When in doubt, leave the internal name
alone and only update prose/branding.

## Gotchas

- Node **must be ≥22** — `lib/compression.js` uses `zlib.zstdCompressSync`/
  `zstdDecompressSync`, built into Node 22+, no native or wasm zstd deps.
- `data/` is gitignored and holds the live SQLite DB — `npm test` and a
  local `npm start` both write here; don't commit it, don't assume it's
  empty.
- `.env` is gitignored; copy `.env.example` for local dev.
- `site/vercel.json` currently rewrites `/chat` to a hardcoded IP
  (`69.62.114.97`) — flagged as a possibly-stale reference, not verified
  live in this pass. Don't copy that IP into new config without checking
  it's still correct.
- The three components have three different licenses (see the table above
  and the root [README's License section](README.md#license)) — don't
  assume Apache-2.0 applies inside `protocol/` or `site/`.

## Commits

One concern per commit. If you touch wire format, protocol docs, and the
CHANGELOG all belong in the same commit as the code change — don't split a
breaking change from its documentation.
