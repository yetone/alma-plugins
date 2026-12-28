# xAI Grok Auth

Use your **SuperGrok subscription** with Alma via xAI OAuth.

Mirrors OpenCode's built-in xai plugin: after login, requests go to the
standard OpenAI-compatible xAI API (`https://api.x.ai/v1`) with your
subscription's OAuth access token as the Bearer credential — no API key or
per-token billing needed.

## How it works

- **OAuth client**: reuses the public Grok-CLI `client_id` that xAI ships for
  desktop OAuth flows (xAI's auth server rejects loopback OAuth from
  non-allowlisted clients). The redirect URI is pinned to
  `http://127.0.0.1:56121/callback` — the port is part of the client
  registration and cannot change.
- **Flow**: PKCE (S256) authorization-code flow against `auth.x.ai`, with
  `plan=generic` and state/nonce validation.
- **Scopes**: `openid profile email offline_access grok-cli:access api:access`
- **Token refresh**: proactive refresh 2 minutes before the JWT `exp` claim,
  single-flight so a rotating refresh token is never replayed, plus a
  401-force-refresh-retry path for tokens invalidated server-side.
- **Models**: static fallback list; the Fetch button pulls the live catalog
  from `/v1/language-models` (falling back to `/v1/models`).
- **Account display**: email/name/avatar come from xAI's OIDC userinfo
  endpoint (`auth.x.ai/oauth2/userinfo`), with JWT claims and Gravatar as
  fallbacks.
- **Quota**: xAI exposes no subscription-quota endpoint, so quota is captured
  opportunistically from the rate-limit headers on api.x.ai responses
  (OpenAI-style `x-ratelimit-*` and IETF `ratelimit-*` both understood).
  Numbers appear in settings after the first chat request and update with
  every call; the Refresh button also probes `/v1/models` for headers.

## Usage

1. Install and enable the plugin.
2. Open **Settings → Providers → xAI Grok (SuperGrok)** and click **Connect**.
3. Complete the login in your browser (requires an active SuperGrok
   subscription on your xAI account).
4. Pick a Grok model in the chat model selector.

## Multiple accounts

Use **Add account** in provider settings to authorize another personal account.
Check which account the browser is authorizing. Reconnecting the same xAI
subject updates that account instead of adding a duplicate.

The Grok control below the composer selects a global account by default.
Choose automatic routing to assign new conversations to the least busy account.
Assignments persist across restarts. Use the pin button to override either mode
for one conversation, or unpin to follow the global mode again.

Requests without a conversation ID use the global account. A running request
stays on its original account, including any authentication retry. Rate limits
do not trigger a switch. Remove accounts individually in provider settings.

Run the offline tests from this directory with `bun test routing.test.ts`.

## Disclaimer

For personal use with your own SuperGrok subscription only. Not for
commercial resale or multi-user services.

[![Powered by Alma](https://alma.now/badge.svg)](https://alma.now)
