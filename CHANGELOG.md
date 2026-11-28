# Changelog

## 0.9.0

### Added

- Live change signals from the host's mux, over `thinkterm cli events --format
  json`. The plugin holds one stream per watched host and tells open views
  that something changed, so the tree updates when a pane opens or closes
  rather than on the next poll.
- Notices for the events `cli list` cannot express: a program exiting, a
  command finishing, a bell and a notification, shown in the monitor header.
- `GET /:hostId/events-status` reports whether a host can stream, and a
  `WS /plugin-ws/wezterm-monitor/events` socket carries the signals.

### Changed

- Polling stays on as the fallback, at 15 s instead of 5 s. Streaming is an
  optimisation: a host with no stream, a dropped socket or a missed message
  costs latency, never correctness.

## 0.8.1

### Changed

- The pane preview asks the CLI for `--format vt` instead of `--format html`.
  The escape sequences are parsed into styled React spans, so a pane's output
  is never parsed as HTML and the preview no longer needs a sanitiser or
  `dangerouslySetInnerHTML`.

### Fixed

- Every route now answers 403 to a user without the plugin's `use`
  permission. The frontend already hid the UI, but a frame could still reach
  the routes.
- `manifest.json` now carries `repository` and `docs`.

## 0.8.0

### Added

- Every host's WezTerm/ThinkTerm windows, tabs and panes in one tree.
- Live pane text preview with the pane's own colours.
- Split, zoom, focus, kill, label and rename panes and tabs.
- A WezTerm panel beside any SSH terminal, a dashboard card and a host action.
- Three operations for the assistant and MCP surfaces.
