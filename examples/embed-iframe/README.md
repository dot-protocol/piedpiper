# Vanilla iframe embed

The simplest possible piperchat integration: one `<iframe>` plus a few lines
of `postMessage` to drive theme and identity.

## Run it

Start a piperchat node:

```bash
cd ../..
npm install
npm start    # → http://localhost:4100
```

Open `index.html` directly in your browser (or serve it):

```bash
python3 -m http.server 8000
# → http://localhost:8000/index.html
```

Change the color pickers and click **Apply theme** — the embedded chat
re-skins instantly via `postMessage`.

## What to copy into your own app

```html
<iframe
  src="https://chat.yourcompany.com/?embed=1&theme=light&accent=%232563eb"
  style="width:100%; height:600px; border:0;"
></iframe>
```

That's it. The iframe handles:
- per-user identity (auto-generated, persisted to its own `localStorage`)
- end-to-end encryption
- message history
- typing UI, attachments, push notifications (if VAPID keys are set on server)

## Inject identity from your auth layer

If your users already have an account, generate piperchat keys for them
server-side (or once per device, then bind to the account):

```js
iframe.contentWindow.postMessage({
  type: 'piperchat:set-identity',
  ed25519_priv: USER_KEYS.signing,    // 64 or 128 hex
  x25519_priv:  USER_KEYS.encryption, // 64 hex
  username:     currentUser.handle,
  channel:      'support-' + currentUser.companyId,
}, '*');
```

> ⚠️ **Security:** the private keys leave your auth server and enter the
> iframe. Treat them as you would a session cookie. Never log them. The
> iframe holds them in memory only — they're never sent back to the
> piperchat server.

## License

Apache 2.0
