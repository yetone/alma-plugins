<h1 align="center">WorkBuddy Models for Alma</h1>

<p align="center"><b>Use WorkBuddy models (CN and Global) directly inside Alma: built-in OAuth sign-in, live credit multipliers shown next to model names, streaming chat and tool calls.</b></p>

<p align="center">
  <a href="README.md">中文</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/087xiaoqian/alma-workbuddy-provider/issues">Issues</a>
</p>

## Overview

A standalone Alma `provider` plugin that exposes WorkBuddy models in Alma's model picker, grouped as `WorkBuddy` (CN) and `WorkBuddy 国际版` (Global). Sign in once via OAuth in your browser — no other client or desktop app required.

The plugin never provides or shares accounts, and never bypasses billing: every call consumes your own account's credits at the upstream multiplier.

## Risk notice

> **WorkBuddy restricts unofficial client requests. If upstream tightens its limits, this plugin may stop working. Use the official WorkBuddy client when in doubt.**

## Quick start

- Install from GitHub URL: `Settings → Plugins → Install` → `https://github.com/087xiaoqian/alma-workbuddy-provider`
- Or copy `manifest.json`, `main.js`, `proxy.mjs`, `transport.js` into `<Alma plugins dir>/workbuddy-provider/` and click Refresh under `Settings → Plugins`.
- Grant the `providers:manage` permission, then sign in via the composer status bar item (`登录 WorkBuddy`) or `Settings → Providers → WorkBuddy` / `WorkBuddy 国际版` → Sign in.

## Features

| Feature | Description |
| --- | --- |
| Built-in OAuth | Browser authorization + polling; sessions kept in memory only |
| CN & Global | `codebuddy.cn`, `workbuddy.ai`, `codebuddy.ai` supported; multiple accounts, switchable region |
| Automatic refresh | Tokens refreshed ~2 minutes before expiry and persisted locally |
| Pricing labels | `×multiplier`, `免费` (free promo active), `折后 ×…` (discounted) |
| Full chat pipeline | Streaming and non-streaming, tool calls via standard provider registration |

## Disclaimer

For personal learning and research only. Third-party access carries account restriction or ban risk, and normal billing does not imply official permission. Unaffiliated with Tencent or WorkBuddy.

## License

[MIT](LICENSE) · Copyright (c) 2026 087xiaoqian

Protocol transport bundled from an MIT-licensed upstream project; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for its copyright and license.
