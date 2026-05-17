# CRM support panel

A working demo of what a SaaS-style **per-customer support chat** looks like
when you embed piperchat into a CRM.

The agent sees a list of open tickets on the left. Clicking a ticket loads
that customer's encrypted chat channel on the right. New messages on
*other* tickets surface as unread badges in real time — driven by the
metadata-only `piperchat:message-received` event from the iframe.

The CRM holds zero plaintext. Only the agent's browser (and the customer's)
ever sees the actual message bodies.

## Run it

1. Start a piperchat node:
   ```bash
   cd ../..
   npm install
   npm start    # → http://localhost:4100
   ```

2. Serve this folder:
   ```bash
   python3 -m http.server 8000
   # → http://localhost:8000/
   ```

3. First visit will alert about missing keys. Open the browser console and
   run:
   ```js
   window.generateAgentKeys()
   ```
   then reload. (In production, your auth server provisions these.)

4. Click a ticket. The chat panel loads with the agent's identity injected
   and the channel set to that customer's per-tenant channel name.

5. Open `http://localhost:4100/?username=alice-acme&channel=cust-acme` in
   another tab to simulate the customer side. Messages flow end-to-end.

## Architecture

```
┌────────────────────────────────────┐         ┌──────────────────┐
│         CRM (this page)            │         │  piperchat node  │
│  ┌─────────┐    ┌───────────────┐  │         │   (relay only)   │
│  │ Tickets │    │  <iframe>     │  │         │                  │
│  │ list    │ ─▶ │  piperchat    │ ◀┼─ HTTPS ─┤  ciphertext-only │
│  │ (UI)    │    │  embed=1      │  │         │  store + SSE fan │
│  └─────────┘    └───────────────┘  │         │  out             │
│       ▲              │             │         └──────────────────┘
│       │ unread       │ ciphertext                    │
│       └──────────────┘  (cannot                      │
│        metadata only    decrypt)                     │
└────────────────────────────────────┘                 │
                                                       ▼
                                              ┌─────────────────┐
                                              │  Customer side  │
                                              │  (your product  │
                                              │   or piperchat  │
                                              │   open UI)      │
                                              └─────────────────┘
```

## What's enforced

For real-world use, the agent (or your backend on the agent's behalf) should
claim each per-customer channel via the admin API so unauthorized parties
cannot post into it:

```bash
# Each new customer = new channel claimed by support agent
curl -X POST https://chat.yourcompany.com/channels/cust-acme/claim \
  -H 'Content-Type: application/json' \
  -d '{"ts":..., "ed25519_pub":"<agent>", "sig":"<sig>"}'

# Add the customer as a member
curl -X POST https://chat.yourcompany.com/channels/cust-acme/members \
  -d '{"ts":..., "ed25519_pub":"<agent>", "sig":"<sig>", "target_dot1":"dot1:<customer>", "role":"member"}'
```

The full claim/add/audit flow has a UI at `/admin` on the piperchat node.

## License

Apache 2.0
