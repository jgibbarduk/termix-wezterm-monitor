# WezTerm Monitor for Termix

A [Termix](https://termix.site) plugin that shows and drives every WezTerm or
ThinkTerm window, tab and pane on your hosts, from inside Termix.

Modeled on the official [Tmux Monitor](https://github.com/Termix-SSH/Plugin-Tmux-Monitor)
plugin, for a multiplexer that works differently.

## Screenshots

![WezTerm Monitor: the pane tree on the left, a live preview and a send box on the right](docs/screenshots/panel.svg)

<sub>The pane tree on the left, a live preview of the selected pane on the
right, and a box to run a command in it. This is a placeholder — see
[docs/screenshots](docs/screenshots) for how to replace it.</sub>

## Why this is not just "tmux monitor for WezTerm"

tmux runs as a **server on the host**. Anyone who can SSH to that host can
attach to a session, because the session belongs to the host.

WezTerm is not that. `wezterm cli` talks to a **mux server over a unix socket**,
and that mux belongs to the desktop session where WezTerm is running. So:

| | tmux | WezTerm |
|---|---|---|
| Sessions live | on the host | in the desktop's mux |
| Attach from browser | yes, into tmux | no — the pane stays on the desktop |
| Headless host | works | no mux, nothing to show |
| Discovery | `command -v tmux` | a binary **and** a live socket |

Detection therefore has to prove three things before anything else works: a
binary exists, a socket exists, and the socket *answers*. A stale socket left
by a stopped server is ignored.

## Features

- Every host's windows, tabs and panes in one tree
- Live pane text preview, refreshed every 3s
- Split right/down, zoom, focus, kill
- Rename tabs, label panes
- Send text to a pane, optionally submitting it
- New windows and tabs
- A panel beside any SSH terminal, with an edge button
- Dashboard card and host action

ThinkTerm-specific fields (`space`, `project`, `thread`) are read when present
and ignored on stock WezTerm, so both work.

## Install

Termix 26.11.2 or newer, plugin API 2.

```bash
npm install
npm run build
npm run pack          # writes wezterm-monitor-<version>.tmxplug
```

In Termix: **Settings → Plugins → Developer mode**, then upload the `.tmxplug`.
A locally built plugin installs as `unverified` — expected, and the only
consequence is that it stays off the MCP/assistant operations surface, which
Termix reserves for registry-signed plugins.

Then enable it per host: **Hosts → the host → Edit → WezTerm → Enable**.

## Requirements on the host

- `wezterm` or `thinkterm` installed
- a running mux (start WezTerm, or `wezterm-mux-server --daemonize`)

Detection checks the usual install paths (`/Applications/WezTerm.app`,
`/opt/homebrew/bin`, `/usr/local/bin`, `$HOME/.local/bin`) and the usual socket
locations (`$WEZTERM_UNIX_SOCKET`, `~/.local/share/{wezterm,thinkterm}/sock`,
and the XDG runtime dir). It looks by absolute path first, because a
non-interactive SSH command does not inherit your interactive `PATH`.

## Docs

- [ThinkTerm: what the source says](docs/thinkterm.md) — the `cli list` JSON
  contract, why `pane_id` is sometimes a string, and what this plugin
  deliberately leaves out.

## Development

```bash
npm install
npm run typecheck
npm test
npm run validate
```

`npm test` covers the detection-script contract, the pane parser (both
flavours), pane-id validation and route input validation. The frame checker in
the SDK (`checkFrameApp`) cannot run outside Termix's monorepo, because it
imports `@termix-ssh/plugin-host`, which is not published.

### Layout

```
manifest.json        what the plugin is and may do
src/backend/         activate(ctx): routes, operations, detection
  wezterm.ts         binary/socket detection, CLI runner, pane parsing
  hosts.ts           one connection helper and the domain commands
  routes.ts          Express routes on ctx.http.router()
  summary.ts         cached per-host pane counts
  operations.ts      the three operations other surfaces can call
src/frontend/        activate(app): tab, card, panel, host section
locales/en.json      every string
tests/               parser, detection and route tests
```

## Licence

MIT. See [LICENSE](LICENSE).
