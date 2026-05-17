// SPDX-License-Identifier: Apache-2.0
//
// <PiperChat /> — React component wrapping the piperchat iframe.
//
// Install (no npm package needed — copy this file into your project):
//   cp PiperChat.jsx your-app/src/components/
//
// Use:
//   <PiperChat
//     src="https://chat.yourcompany.com"
//     channel={`team-${user.teamId}`}
//     identity={{
//       ed25519_priv: user.piperKeys.signing,
//       x25519_priv:  user.piperKeys.encryption,
//       username:     user.handle,
//     }}
//     theme={{ accent: '#2563eb', bg: '#fafafa', surface: '#ffffff' }}
//     onMessage={(meta) => console.log('new msg in', meta.channel, 'from', meta.from)}
//   />

import { useEffect, useRef, useState } from 'react';

export function PiperChat({
  src,
  channel,
  identity,
  theme,
  preset = 'light',          // 'light' | 'dark'
  className,
  style,
  height = 600,
  onReady,
  onMessage,
}) {
  const iframeRef = useRef(null);
  const [ready, setReady] = useState(false);

  // Build initial URL with embed mode + theme preset + accent (if given).
  // Runtime updates flow via postMessage below.
  const url = (() => {
    const u = new URL(src);
    u.searchParams.set('embed', '1');
    if (preset) u.searchParams.set('theme', preset);
    if (theme && theme.accent) u.searchParams.set('accent', theme.accent);
    return u.toString();
  })();

  // Listen for iframe → host events
  useEffect(() => {
    function onMsg(e) {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;
      // Same-origin check is up to the host; the iframe accepts '*'.
      if (msg.type === 'piperchat:ready') {
        setReady(true);
        if (onReady) onReady();
      } else if (msg.type === 'piperchat:message-received' && onMessage) {
        onMessage(msg.payload);  // metadata only — no ciphertext
      }
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onReady, onMessage]);

  // Inject identity once ready
  useEffect(() => {
    if (!ready || !identity || !iframeRef.current) return;
    iframeRef.current.contentWindow.postMessage({
      type: 'piperchat:set-identity',
      ...identity,
      channel,
    }, '*');
  }, [ready, identity, channel]);

  // Apply theme overrides whenever they change
  useEffect(() => {
    if (!ready || !theme || !iframeRef.current) return;
    const vars = {};
    if (theme.accent)  { vars['--accent'] = theme.accent; vars['--primary'] = theme.accent; }
    if (theme.bg)      { vars['--bg']      = theme.bg; }
    if (theme.surface) { vars['--surface'] = theme.surface; vars['--card'] = theme.surface; }
    if (theme.text)    { vars['--text']    = theme.text; }
    if (theme.radius)  { vars['--radius']  = theme.radius; }
    iframeRef.current.contentWindow.postMessage({
      type: 'piperchat:set-theme',
      vars,
    }, '*');
  }, [ready, theme]);

  // Switch channel without remounting
  useEffect(() => {
    if (!ready || !channel || !iframeRef.current) return;
    iframeRef.current.contentWindow.postMessage({
      type: 'piperchat:set-channel',
      channel,
    }, '*');
  }, [ready, channel]);

  return (
    <iframe
      ref={iframeRef}
      src={url}
      title="piperchat"
      className={className}
      style={{
        width: '100%',
        height,
        border: 0,
        ...style,
      }}
      allow="microphone; clipboard-write"
    />
  );
}

export default PiperChat;
