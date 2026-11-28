# ThinkTerm: what the source says

Notes from reading [RoversX/ThinkTerm](https://github.com/RoversX/ThinkTerm)
while building this plugin. Everything here is quoted from or traced to the
source, not inferred from the CLI's behaviour.

Pinned at commit `ad6391a`, matching the installed `0.6.2`.

## It really is a WezTerm fork

```
NOTICE                     Copyright (C) 2026 RoversX, GPL-3.0-only
wezterm-client/            the mux client, unchanged name
wezterm-gui/               the GUI
codec/src/lib.rs           CODEC_VERSION: usize = 89
wezterm-mux-server/
thinkterm-*                the parts ThinkTerm adds
```

It keeps WezTerm's crate names and its wire protocol. That last point is why
this plugin needs no fork-specific path: the same `cli` invocation and the same
JSON reach both binaries.

`CODEC_VERSION = 89` is asserted in `codec/src/lib.rs` against the installed
`0.6.1` mux server, which is why a newer client prints:

```
WARN mux server is running 0.6.1, this client is 0.6.2.
     Codec version 89 matches, so they interoperate...
```

## `cli list` is a documented contract

From `wezterm/src/cli/list.rs`:

```rust
// This will be serialized to JSON via the 'List' command.
// As such it is intended to be a stable output format,
// Thus we need to be careful about both the fields and their types,
// herein as they are directly reflected in the output.
```

Fields this plugin reads, and what each really is:

| Field | Type | Notes |
|---|---|---|
| `window_id` | number | |
| `tab_id` | number | |
| `pane_id` | number **or** string | see below |
| `label` | string? | user-set pane label |
| `machine` | string? | set only when the pane is on another server |
| `workspace` | string | |
| `title` | string | the program's title, not the label |
| `cwd` | string | a `file://` URL, not a path |
| `size` | object | `rows`, `cols`, `pixel_width`, `pixel_height`, `dpi` |
| `tab_title`, `window_title` | string | |
| `is_active`, `is_zoomed` | bool | `is_zoomed` absent on some releases |
| `tty_name` | string? | |
| `space`, `space_id`, `project`, `project_id`, `thread`, `thread_id` | string? | flattened, ThinkTerm only |

### `pane_id` is not always a number

This is the detail that bit an earlier version of this plugin.

```rust
/// A pane's id as `list` gives it: a number for one of this machine's, and
/// `MACHINE/ID` for one on a server -- a string, so that it is never taken
/// for one of this machine's and passed to `--pane-id`, but to `--pane`.
#[serde(untagged)]
enum ListedPaneId {
    Here(PaneId),
    There(String),
}
```

`Number("box1/18")` is `NaN`, so a parser that only accepts numbers drops every
remote pane **silently** — the listing looks complete and simply is not.

A remote pane also addresses differently. From `zoom_pane.rs`:

```rust
#[arg(long)]
pane_id: Option<PaneId>,

/// The pane by name rather than id: its label, its thread's name
/// (a thread with one pane), or `thread/label`.
#[arg(long, conflicts_with = "pane_id")]
pane: Option<String>,
```

So: `--pane-id <n>` for a local pane, `--pane <ref>` for one on another machine.
They conflict, so it has to be one or the other.

## `pane` accepts more than an id

`--pane` takes a label, a thread name, or `thread/label`. That is a second
addressing scheme this plugin does **not** use — it always passes the id from
`list` — but it means a pane can be targeted by something human-readable.

## `send-text` and Enter

From `send_text.rs`:

```rust
/// Then press Enter, as `send-key enter` does, a moment after the text:
/// a program that reads it as a paste would otherwise take the Enter as
/// part of it.
enter: bool,
```

The delay is deliberate. Appending `\r` to the payload instead would let a
bracketed-paste-reading program swallow it. Hence `--no-paste --enter` rather
than a newline in the text.

## Surface this plugin deliberately ignores

ThinkTerm adds features WezTerm has no equivalent for. Each is a product
decision, not a contract this plugin needs:

| Subcommand | What it does |
|---|---|
| `share`, `share_watch` | share a pane with another account |
| `web_server`, `web_token` | serve panes over HTTP to a browser |
| `thread` | the sidebar's threads: list them, or make one |
| `agent` | query coding-agent status in panes |
| `open_page` | open a plugin's page in a pane |
| `events` | a stream of pane/tab/program events |
| `wait`, `send_key` | program exit and key names (`ctrl+c`, `up`) |
| `reverse` | reverse access |
| `tailnet` | its own tailnet integration |

`space`/`project`/`thread` already arrive through `list`, so this plugin shows
them without calling `thread`.

## Reproducing this

```bash
git clone --depth 1 https://github.com/RoversX/ThinkTerm
cd ThinkTerm

# the JSON contract
sed -n '288,340p' wezterm/src/cli/list.rs

# the remote-pane id
rg -n "enum ListedPaneId" -A14 wezterm/src/cli/list.rs

# the pane flags every command shares
rg -n "conflicts_with = \"pane_id\"" wezterm/src/cli/*.rs

# protocol compatibility
rg -n "CODEC_VERSION" codec/src/lib.rs
```

## A note on licensing

ThinkTerm is **GPL-3.0-only**. This plugin is MIT and talks to it only through
`wezterm cli` over SSH — a process boundary, not code reuse. Nothing here is
derived from ThinkTerm's source; the quotes exist to document the interface.
