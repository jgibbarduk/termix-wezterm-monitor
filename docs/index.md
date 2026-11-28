WezTerm Monitor shows every WezTerm or ThinkTerm window, tab and pane on your hosts, from inside Termix. It reads the WezTerm multiplexer's own state over SSH, so you can see what is running on a machine without leaving Termix, and act on it — split a pane, close one, send a command, or focus it on that machine's screen.

It is modelled on Tmux Monitor and works the same way, with one important difference explained below.

## How WezTerm differs from tmux

tmux runs as a **server on the host**. Anyone who connects to that host over SSH can attach to a session, because the session belongs to the host.

WezTerm is not a host-side server. Its `wezterm cli` command talks to a **mux server over a unix socket**, and that mux belongs to the desktop session where WezTerm is running. So:

- A host shows panes only while WezTerm (or ThinkTerm) is **running on that machine**, with a GUI session.
- A headless server with no desktop session has no mux, so it shows "No WezTerm mux server".
- "Attach" from Termix opens an ordinary SSH terminal to that host. It does not bring a WezTerm pane into the browser — the pane stays on the desktop.

If you want sessions that survive closing the terminal on a remote box and can be attached from anywhere, tmux is still the right tool. WezTerm's mux is a desktop feature.

## Turn it on for a host

The host needs, at minimum:

- `wezterm` or `thinkterm` installed, and
- a running mux server (start WezTerm, or `wezterm-mux-server --daemonize`).

Open the host in Manage and turn on **Enable WezTerm Monitor**. Then pick **WezTerm** from the host's menu.

The plugin finds the binary and the socket itself. It checks the usual install paths (`/Applications/WezTerm.app`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`) and the usual socket locations (`$WEZTERM_UNIX_SOCKET`, `~/.local/share/wezterm/sock`, `~/.local/share/thinkterm/sock`, and the XDG runtime directory). A socket is only accepted if a real `cli list` answers on it, so a stale socket left by a stopped server is ignored.

A non-interactive SSH command does not inherit your interactive `PATH`, which never contains Homebrew or `~/.local/bin`. That is why detection looks at absolute paths first.

## What you can do

- See every window, tab and pane as a tree, with the flavour and version that answered.
- Preview a pane's recent text, refreshed every few seconds.
- Split a pane right or down, zoom it, focus it on the machine's screen.
- Set a pane label or rename a tab.
- Send text to a pane, optionally submitting it.
- Open a new window, or a new tab in an existing window.
- Close a pane.
- Open an SSH terminal to that host from the pane you are looking at.

ThinkTerm adds fields that stock WezTerm does not, such as `space`, `project` and `thread`. The plugin reads them when present and ignores them otherwise, so both work.

## Panel beside the terminal

On a host with WezTerm Monitor on, open the WezTerm panel from the tab menu of an SSH terminal. It lists that host's panes using the same tree and preview, in a narrower layout.

The panel is offered from the tab menu rather than as an edge button, because the companion panel API is only present on Termix 26.10.3 and later.

## Operations

The plugin declares three operations, so the assistant, the MCP server, Automations and the CLI can use it:

| Operation | Scope | Risk |
| --- | --- | --- |
| `wezterm-monitor.list-panes` | host | read |
| `wezterm-monitor.pane-count` | host | read |
| `wezterm-monitor.kill-pane` | a pane | destructive |

`kill-pane` describes what it would do before doing it.

Who can use the plugin is set by the `wezterm-monitor.use` permission. Admins and users have it at first.

## Troubleshooting

**"No WezTerm mux server found on this host"** — no binary was found, or a binary was found but no socket answered. Check that WezTerm is running under the same user that Termix connects as, and that `wezterm cli list` works in a shell on that machine.

**"No panes open" but the mux is running** — the mux has no windows. Start one with `wezterm start`, or let Termix open a new window.

**The version shown is older than the app** — WezTerm's mux server keeps running from the build that started it. Restart it to pick up a new version. The two still interoperate.
