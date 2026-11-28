import type { Client } from "ssh2";
import { shScript } from "./helpers.js";

/**
 * WezTerm is not a server-side multiplexer the way tmux is. Its `cli` talks to
 * a *mux server* over a unix socket, and that server only exists on a machine
 * where WezTerm (or ThinkTerm) is actually running. A host with no GUI session
 * has no mux to drive, so detection has to prove three things before anything
 * else can work:
 *
 *   1. a binary that speaks `cli` exists, and where it is,
 *   2. a mux socket exists and answers,
 *   3. which of those two dialects it speaks (stock WezTerm vs ThinkTerm,
 *      which is a Rust fork with extra subcommands such as `thread` and
 *      `web-server`).
 *
 * A non-interactive SSH command gets `/usr/bin:/bin:...`, which never includes
 * a Homebrew or user-local install, so the binary is looked up by absolute
 * path rather than `command -v`.
 */

/** Where a GUI install puts the binary. Checked in order. */
const BINARY_CANDIDATES = [
  "wezterm",
  "thinkterm",
  "/Applications/WezTerm.app/Contents/MacOS/wezterm",
  "/Applications/ThinkTerm.app/Contents/MacOS/thinkterm",
  "/opt/homebrew/bin/wezterm",
  "/usr/local/bin/wezterm",
  "/opt/homebrew/bin/thinkterm",
  "/usr/local/bin/thinkterm",
  "$HOME/.local/bin/wezterm",
  "$HOME/.local/bin/thinkterm",
];

/**
 * Where a mux socket lives when the environment does not say. `~/.local/share`
 * is the documented default for both binaries; the XDG runtime dir is what a
 * Linux session uses when it has one.
 */
const SOCKET_CANDIDATES = [
  "$HOME/.local/share/wezterm/sock",
  "$HOME/.local/share/thinkterm/sock",
  "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/wezterm/sock",
  "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/thinkterm/sock",
];

export interface WeztermEnvironment {
  /** Absolute path or bare name of the binary that answered `cli`. */
  binary: string;
  /** Socket path the CLI reached its mux server on. */
  socket: string;
  /** `wezterm` or `thinkterm`, from `--version`. */
  flavour: "wezterm" | "thinkterm";
  /** Version string as printed, e.g. `wezterm 20240203-110809-5046fc22`. */
  version: string;
}

/**
 * One probe that finds the binary and the socket together. Each line is
 * `key=value` so the parser does not care about order.
 *
 * The socket test is the real one: a socket file existing proves nothing if it
 * belongs to a stopped server, so every candidate is confirmed by a `cli list`
 * that has to exit 0.
 */
export function buildDetectionScriptForTest(): string {
  return buildDetectionScript();
}

function buildDetectionScript(): string {
  return [
    // Keep any socket the SSH layer passed through before clearing the rest,
    // so it can be tried first. It is empty when nothing was passed.
    'WS="$WEZTERM_UNIX_SOCKET"',
    "unset WEZTERM_UNIX_SOCKET WEZTERM_PANE WEZTERM_EXECUTABLE",
    // Each candidate is an unquoted shell word so that a $HOME entry expands
    // and a literal path stays literal; none of them contain spaces.
    `for b in ${BINARY_CANDIDATES.join(" ")}; do`,
    '  case "$b" in',
    '    /*) [ -x "$b" ] && BIN="$b" && break ;;',
    '    *)  p=$(command -v "$b" 2>/dev/null) && [ -n "$p" ] && BIN="$p" && break ;;',
    "  esac",
    "done",
    '[ -z "$BIN" ] && { echo "found=0"; exit 0; }',
    'echo "found=1"',
    'echo "binary=$BIN"',
    'v=$("$BIN" --version 2>/dev/null | head -1)',
    'echo "version=$v"',
    'case "$v" in',
    `  thinkterm*) echo "flavour=thinkterm" ;;`,
    `  *) echo "flavour=wezterm" ;;`,
    "esac",
    `for s in "$WS" ${SOCKET_CANDIDATES.join(" ")}; do`,
    '  [ -S "$s" ] || continue',
    '  if WEZTERM_UNIX_SOCKET="$s" "$BIN" cli list >/dev/null 2>&1; then',
    '    echo "socket=$s"',
    "    exit 0",
    "  fi",
    "done",
    'echo "socket="',
  ].join("\n");
}

export function parseDetection(output: string): WeztermEnvironment | null {
  const map = new Map<string, string>();
  for (const line of output.split("\n")) {
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  if (map.get("found") !== "1") return null;
  const binary = map.get("binary");
  const socket = map.get("socket");
  if (!binary || !socket) return null;
  const flavour = map.get("flavour") === "thinkterm" ? "thinkterm" : "wezterm";
  return { binary, socket, flavour, version: map.get("version") ?? "" };
}

const environments = new WeakMap<Client, Promise<WeztermEnvironment | null>>();

/**
 * Detect once per connection, but only remember success.
 *
 * A pooled ssh2 Client lives far longer than the mux we are probing for: a
 * timed-out probe, or WezTerm restarting (which moves its socket), would
 * otherwise pin the connection to a null or dead answer for its whole life.
 * Caching only a positive result means the next call retries.
 */
export function detectEnvironment(
  conn: Client,
): Promise<WeztermEnvironment | null> {
  const known = environments.get(conn);
  if (known) return known;

  const probe = execCommand(conn, shScript(buildDetectionScript()))
    .then(parseDetection)
    .catch(() => null);

  const cached = probe.then((env) => {
    // Drop anything that is not a live environment so the next call re-probes.
    if (!env) {
      environments.delete(conn);
      return null;
    }
    return env;
  });
  environments.set(conn, cached);
  return cached;
}

/**
 * Forget a connection's detected environment. Called when a command fails, so
 * a mux that moved or restarted is looked for again instead of retried against
 * a dead socket.
 */
export function forgetEnvironment(conn: Client): void {
  environments.delete(conn);
}

/** Run a command over an ssh2 exec channel and return stdout. */
export function execCommand(
  conn: Client,
  command: string,
  timeoutMs = 30_000,
): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  let settled = false;
  let channel: { close?: () => void } | null = null;

  const timer = setTimeout(() => {
    // Close the channel too: otherwise the remote `cli` keeps its session
    // open until the server reaps it.
    try {
      channel?.close?.();
    } catch {
      // channel already gone
    }
    finish(new Error("Command timed out"));
  }, timeoutMs);

  function finish(error: Error | null, value?: string) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(value ?? "");
  }

  try {
    conn.exec(command, (err, stream) => {
      if (err) return finish(err);
      channel = stream;
      // SSH delivers raw bytes at arbitrary packet boundaries, so a multi-byte
      // character can straddle two chunks. Buffer them and decode once.
      const out: Buffer[] = [];
      const errs: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => {
        out.push(chunk);
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        errs.push(chunk);
      });
      stream.on("error", finish);
      stream.on("close", (code: number | null) => {
        const stdout = Buffer.concat(out).toString("utf8").replace(/\r\n/g, "\n");
        const stderr = Buffer.concat(errs).toString("utf8");
        if (code !== 0 && stdout === "") {
          finish(new Error(stderr.trim() || `exited with code ${code}`));
        } else {
          finish(null, stdout.trim());
        }
      });
    });
  } catch (error) {
    // ssh2 throws synchronously when the socket is already gone.
    finish(error instanceof Error ? error : new Error(String(error)));
  }

  return promise;
}

/**
 * Build one `cli` invocation against a detected environment.
 *
 * The socket and binary are absolute and quoted, so a host setting cannot
 * smuggle another command in. `cli` is the same for both flavours; only the
 * subcommands differ, and those are chosen by the caller.
 */
export function cliCommand(env: WeztermEnvironment, args: string[]): string {
  const binary = /^[\w./-]+$/.test(env.binary) ? env.binary : `'${env.binary}'`;
  const socket = `'${env.socket.replace(/'/g, `'\\''`)}'`;
  return shScript(
    `WEZTERM_UNIX_SOCKET=${socket} ${binary} cli ${args.join(" ")}`,
  );
}

/** Run a `cli` subcommand and return its stdout. */
export function runCli(
  conn: Client,
  env: WeztermEnvironment,
  args: string[],
  timeoutMs = 20_000,
): Promise<string> {
  return execCommand(conn, cliCommand(env, args), timeoutMs);
}

export interface WeztermPane {
  windowId: number;
  tabId: number;
  /** Numeric id for a local pane; -1 for one on another machine. */
  paneId: number;
  /** The id as the CLI printed it: "18" or "MACHINE/18". */
  paneRef: string;
  /** True when this pane lives on another server and needs `--pane`. */
  isRemote: boolean;
  /** User-set pane label, or null. */
  label: string | null;
  /** Present on ThinkTerm only. */
  machine: string | null;
  workspace: string;
  title: string;
  cwd: string;
  size: { rows: number; cols: number };
  tabTitle: string;
  windowTitle: string;
  isActive: boolean;
  isZoomed: boolean;
  hasUnseenOutput?: boolean;
  /** Present on ThinkTerm only. */
  space?: string;
  spaceId?: string;
  project?: string;
  projectId?: string;
  thread?: string;
  threadId?: string;
}

/**
 * `cli list --format json` is stable across both flavours and always carries
 * the window/tab/pane triple, so that is the one source of truth for the tree.
 * Every field is read defensively: ThinkTerm adds fields, stock WezTerm omits
 * many, and neither is allowed to crash a listing.
 */
export function parsePanes(json: string): WeztermPane[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];

  const panes: WeztermPane[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    // `pane_id` is a number for one of this machine's panes and "MACHINE/ID"
    // for one on another server. Those address differently (`--pane` not
    // `--pane-id`), so keep the raw value and a numeric id when there is one.
    const rawPaneId = row.pane_id;
    const localPaneId =
      typeof rawPaneId === "number"
        ? rawPaneId
        : typeof rawPaneId === "string" && /^\d+$/.test(rawPaneId)
          ? Number(rawPaneId)
          : null;
    const remotePane = typeof rawPaneId === "string" && rawPaneId.includes("/");
    const tabId = Number(row.tab_id);
    const windowId = Number(row.window_id);
    if (localPaneId === null && !remotePane) continue;
    if (!Number.isFinite(tabId)) continue;
    const size = (row.size ?? {}) as Record<string, unknown>;
    panes.push({
      windowId: Number.isFinite(windowId) ? windowId : 0,
      tabId,
      paneId: localPaneId ?? -1,
      paneRef: typeof rawPaneId === "string" ? rawPaneId : String(rawPaneId),
      isRemote: remotePane,
      label: typeof row.label === "string" ? row.label : null,
      machine: typeof row.machine === "string" ? row.machine : null,
      workspace: typeof row.workspace === "string" ? row.workspace : "",
      title: typeof row.title === "string" ? row.title : "",
      cwd: typeof row.cwd === "string" ? row.cwd : "",
      size: {
        rows: Number(size.rows) || 0,
        cols: Number(size.cols) || 0,
      },
      tabTitle: typeof row.tab_title === "string" ? row.tab_title : "",
      windowTitle: typeof row.window_title === "string" ? row.window_title : "",
      isActive: row.is_active === true,
      isZoomed: row.is_zoomed === true,
      hasUnseenOutput: row.has_unseen_output === true,
      space: typeof row.space === "string" ? row.space : undefined,
      spaceId: typeof row.space_id === "string" ? row.space_id : undefined,
      project: typeof row.project === "string" ? row.project : undefined,
      projectId: typeof row.project_id === "string" ? row.project_id : undefined,
      thread: typeof row.thread === "string" ? row.thread : undefined,
      threadId: typeof row.thread_id === "string" ? row.thread_id : undefined,
    });
  }
  return panes.sort((a, b) => a.paneId - b.paneId);
}

export interface WeztermWindow {
  windowId: number;
  title: string;
  tabs: Array<{
    tabId: number;
    title: string;
    panes: WeztermPane[];
  }>;
}

/** Group the flat pane list into windows → tabs → panes for the tree view. */
export function groupPanes(panes: WeztermPane[]): WeztermWindow[] {
  const windows = new Map<number, WeztermWindow>();
  for (const pane of panes) {
    let window = windows.get(pane.windowId);
    if (!window) {
      window = { windowId: pane.windowId, title: pane.windowTitle, tabs: [] };
      windows.set(pane.windowId, window);
    }
    let tab = window.tabs.find((entry) => entry.tabId === pane.tabId);
    if (!tab) {
      tab = { tabId: pane.tabId, title: pane.tabTitle, panes: [] };
      window.tabs.push(tab);
    }
    tab.panes.push(pane);
  }
  for (const window of windows.values()) {
    window.tabs.sort((a, b) => a.tabId - b.tabId);
  }
  return [...windows.values()].sort((a, b) => a.windowId - b.windowId);
}

/**
 * WezTerm numbers panes from 0, so 0 is a real pane id and must be accepted.
 * Anything else has to survive a round trip through the shell as a bare
 * argument, hence the integer and range check.
 */
/** A pane reference a CLI flag can take: "18" or "MACHINE/18". */
export function isPaneRef(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    return false;
  }
  // Each part must start alphanumeric: a leading "-" would be read as a flag
  // by the CLI, and "_" or "." alone selects nothing.
  return /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(value);
}

export function isPaneId(value: unknown): value is number {
  if (value === null || value === undefined || value === "") return false;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n >= 0 && n < 1_000_000_000;
}

/**
 * A pane's text, most recent lines last, as `cli get-text` returns it.
 * `format: "vt"` keeps the SGR escape sequences that colour it
 * (`get-text --format vt`, the same as `--escapes`); `"text"` strips them.
 *
 * Not `--format html`: that hands back markup built from a remote program's
 * output, which the preview would then have to sanitise and inject. Escape
 * sequences become styled React spans instead, so nothing the pane printed is
 * ever parsed as HTML.
 */
export async function paneText(
  conn: Client,
  env: WeztermEnvironment,
  paneRef: string,
  lines = 200,
  format: "text" | "vt" = "text",
): Promise<string> {
  const start = Math.max(0, lines);
  const target = paneRef.includes("/")
    ? ["--pane", `'${paneRef.replace(/'/g, `'\\''`)}'`]
    : ["--pane-id", paneRef];
  return runCli(conn, env, [
    "get-text",
    ...target,
    "--start-line",
    String(-start),
    ...(format === "vt" ? ["--format", "vt"] : []),
  ]);
}

