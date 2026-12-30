# Asterion Bridge third-party notices

The [MIT license](LICENSE) covers the Bridge source. The plugin ZIP includes
the Bridge executable, its macOS pairing helper, the Alma plugin UI and
the license files listed below.
The compiled Go program includes the Go runtime and github.com/coder/websocket
v1.8.14. See the accompanying Go-LICENSE, Go-PATENTS and websocket-LICENSE.txt
in the ZIP. Source licenses are available from [Go](https://go.dev/LICENSE)
and [coder/websocket](https://github.com/coder/websocket/blob/v1.8.14/LICENSE.txt).

## Separately installed components

These downloads are fetched from their publishers on first use. They are
excluded from the plugin archive and are subject to their own licenses.

- [T3 Code 0.1.18](https://github.com/pingdotgg/t3code/releases/tag/v0.1.18)
  ([MIT](https://github.com/pingdotgg/t3code/blob/v0.1.18/LICENSE)).
  The upstream package includes additional dependencies such as the
  [Cursor SDK](https://cursor.com/terms-of-service) and @breezystack/lamejs
  (LGPL-3.0). Retain their original notices.
- [Orca 1.4.326](https://github.com/stablyai/orca/releases/tag/v1.4.326)
  ([MIT](https://github.com/stablyai/orca/blob/27524a42ce82a97ec55cf1ea27f0c7c4179a1dd2/LICENSE)).
  Bridge extracts the headless server, mobile web assets and terminal support
  from the official Apple Silicon distribution for local use.
- [Node.js 26.13.1](https://nodejs.org/dist/v26.13.1/)
  ([licenses](https://github.com/nodejs/node/blob/v26.13.1/LICENSE)).
  Bridge installs this dedicated runtime and its LICENSE alongside Orca.

The OpenCode entry in Orca uses the ACP command configured by Bridge in
its dedicated profile. Bridge does not bundle the OpenCode executable.

Alma and the mobile clients are supplied separately. The project is independent
of their publishers. Do not redistribute a populated component cache or a
profile directory as part of a Bridge release.
