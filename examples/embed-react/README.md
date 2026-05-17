# React component

A drop-in `<PiperChat />` component that wraps the iframe with React-friendly
props for identity, theming, and channel switching.

## Install

There is no npm package — copy the component into your project:

```bash
cp PiperChat.jsx your-app/src/components/
```

No dependencies beyond React 18+. The component is ~100 LOC with comments.

## Use

```jsx
import PiperChat from './components/PiperChat';

function SupportDrawer({ user }) {
  return (
    <PiperChat
      src="https://chat.yourcompany.com"
      channel={`support-${user.companyId}`}
      identity={{
        ed25519_priv: user.piperKeys.signing,
        x25519_priv:  user.piperKeys.encryption,
        username:     user.handle,
      }}
      theme={{
        accent:  '#2563eb',     // your brand
        bg:      '#fafafa',
        surface: '#ffffff',
      }}
      height={500}
      onMessage={(meta) => {
        // metadata only — no ciphertext leaves the iframe
        toast(`new message from ${meta.from_username || meta.from}`);
      }}
    />
  );
}
```

## Props

| Prop | Type | Required | Notes |
|---|---|---|---|
| `src` | `string` | yes | URL of your piperchat instance (no trailing slash) |
| `channel` | `string` | no | Channel name; switches without remount when changed |
| `identity` | `{ ed25519_priv, x25519_priv, username? }` | no | Auto-generated inside iframe if omitted |
| `theme` | `{ accent?, bg?, surface?, text?, radius? }` | no | Applied via CSS vars, re-applied on change |
| `preset` | `'light' \| 'dark'` | no | Default preset (overridden by `theme.*`) |
| `height` | `number \| string` | no | Default `600` |
| `onReady` | `() => void` | no | Fired when iframe boots |
| `onMessage` | `(meta) => void` | no | Metadata-only — `{ from, channel, ts, ... }` |
| `className` | `string` | no | Forwarded to iframe |
| `style` | `object` | no | Merged onto iframe inline style |

## Identity rotation

If the user logs out, unmount the component (React clears the iframe). Don't
try to "swap" identity at runtime — the iframe's `localStorage` cache will
mix with the new identity. Force a remount with a `key` prop tied to the
user id:

```jsx
<PiperChat key={user.id} ... />
```

## License

Apache 2.0
