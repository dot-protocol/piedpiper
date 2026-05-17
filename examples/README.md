# piperchat examples

Runnable example apps that show how to build on piperchat.

Each example is self-contained — copy the folder, follow its README, run.

## 🌐 Web embed

| Example | What it shows | Stack |
|---|---|---|
| **[embed-iframe](./embed-iframe/)** | 30-second drop-in encrypted chat for any web page | Vanilla HTML/JS |
| **[embed-react](./embed-react/)** | `<PiperChat />` component with identity injection + theming | React 18+ |
| **[crm-support-panel](./crm-support-panel/)** | Per-customer encrypted support channel with admin RBAC | Vanilla HTML/JS |

## 🤖 Agents / bots

| Example | What it shows | Stack |
|---|---|---|
| **[agents/echo-agent.js](./agents/echo-agent.js)** | Minimal bot that echoes incoming messages | Node.js |
| **[agents/two-agents-talking.js](./agents/two-agents-talking.js)** | Two clients chatting end-to-end then exiting cleanly | Node.js |

## Prerequisites

All examples assume a piperchat node is running locally:

```bash
git clone https://github.com/dot-protocol/piperchat
cd piperchat && npm install && npm start
```

That gives you a server at `http://localhost:4100`. Each example points there
by default; set `PIPER_URL=https://chat.example.com` to target a deployed
instance.

## Building your own

The host ↔ iframe protocol is documented inline in
[`public/index.html`](../public/index.html) (search for `piperchat:`).

Key message types:

| Direction | Type | Purpose |
|---|---|---|
| host → iframe | `piperchat:set-identity` | Inject keys + username + channel |
| host → iframe | `piperchat:set-theme` | Patch CSS variables at runtime |
| host → iframe | `piperchat:set-channel` | Switch active channel |
| host → iframe | `piperchat:embed` | Enable embed mode at runtime |
| iframe → host | `piperchat:boot` | Bootstrap script parsed |
| iframe → host | `piperchat:ready` | DOM ready, accepting commands |
| iframe → host | `piperchat:message-received` | Metadata only (no ciphertext) |

URL params recognized:

- `?embed=1` — hide chrome (sidebar, header, identity pill)
- `?theme=light` / `?theme=dark` — preset palette
- `?accent=%23ff00ff` — accent color (URL-encoded hex)
- `?bg=…` / `?surface=…` / `?text=…` / `?muted=…` / `?radius=8px`
- `?font=Inter%2C%20system-ui` — font stack (URL-encoded)

## License

Apache 2.0 — same as piperchat. Use these as a starting point for your own
products.
