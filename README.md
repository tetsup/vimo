# Vimo

A browser-first, mobile-friendly Vim-style editor powered by Neovim.

## Backend prototype

The initial backend is a single Node.js HTTP/WebSocket server. It authenticates Linux accounts through PAM, shares one headless Neovim process per Linux user, and controls Neovim through its MessagePack-RPC client over the process standard streams.

### Requirements

- Run the backend as a root-owned service so PAM authentication and `runuser` can establish the authenticated Linux user credentials.

- Node.js 22 or newer
- Neovim 0.9 or newer available as `nvim`
- `runuser` available at `/usr/sbin/runuser`
- PAM development/runtime libraries (`libpam0g-dev` on Debian/Ubuntu)

### Development

```sh
npm install
npm test
npm start
```

The PAM service defaults to `login`; set `PAM_SERVICE` to use a dedicated service configured under `/etc/pam.d`. The WebSocket endpoint is `/api/session`. The first JSON message must be:

```json
{ "type": "authenticate", "username": "linux-user", "password": "..." }
```

After authentication, supported messages are `get_state`, `command` (`command` string), and `input` (`keys` string). Responses are JSON messages with a `type` and optional `requestId`.

Set `ALLOWED_ORIGINS` to a comma-separated allowlist before exposing the service. Bind the server to loopback and use a TLS reverse proxy for browser access. Terminate TLS at a trusted reverse proxy and forward WebSocket upgrades. Do not expose the prototype directly to an untrusted network.
