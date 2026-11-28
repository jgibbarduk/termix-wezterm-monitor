import type { Client } from "ssh2";
import type {
  PluginContext,
  PluginHostSummary,
} from "@termix-ssh/plugin-sdk/backend";
import type { WeztermEnvironment, WeztermPane, WeztermWindow } from "./wezterm.js";
import {
  detectEnvironment,
  forgetEnvironment,
  groupPanes,
  paneText,
  parsePanes,
  runCli,
} from "./wezterm.js";

/** One pooled connection per plugin; Termix reuses it across calls. */
const POOL = "wezterm-monitor";

/**
 * Borrow a connection and hand it a detected environment in one step, so no
 * caller has to remember to probe first or to cope with a host that has no mux.
 */
export async function withWezterm<T>(
  ctx: PluginContext,
  host: PluginHostSummary,
  fn: (conn: Client, env: WeztermEnvironment) => Promise<T>,
): Promise<T> {
  return ctx.ssh.withConnection<T, Client>(
    host.id,
    { pool: POOL, purpose: "wezterm", overrides: { readyTimeout: 60_000 } },
    async (conn) => {
      const env = await detectEnvironment(conn);
      if (!env) {
        throw new WeztermUnavailableError(
          "No running WezTerm mux server found on this host. Start WezTerm (or ThinkTerm) on the desktop there, or set the binary/socket in the host's WezTerm Monitor settings.",
        );
      }
      try {
        return await fn(conn, env);
      } catch (error) {
        // The mux may have restarted on a new socket; probe again next time.
        forgetEnvironment(conn);
        throw error;
      }
    },
  );
}

/** Thrown when a host has the binary but no reachable mux, or neither. */
export class WeztermUnavailableError extends Error {
  readonly code = "WEZTERM_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "WeztermUnavailableError";
  }
}

export async function listPanes(
  conn: Client,
  env: WeztermEnvironment,
): Promise<WeztermPane[]> {
  return parsePanes(await runCli(conn, env, ["list", "--format", "json"]));
}

export interface PaneTree {
  environment: WeztermEnvironment;
  windows: WeztermWindow[];
  totalPanes: number;
}

/** Everything the monitor tab needs for one host, in one round trip. */
export async function paneTree(
  conn: Client,
  env: WeztermEnvironment,
): Promise<PaneTree> {
  const panes = await listPanes(conn, env);
  return {
    environment: env,
    windows: groupPanes(panes),
    totalPanes: panes.length,
  };
}

export async function paneTextFor(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
  lines: number,
): Promise<string> {
  return paneText(conn, env, paneId, lines);
}

/** `cli split-pane` returns the new pane id on stdout. */
export async function splitPane(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
  direction: "right" | "bottom",
): Promise<number> {
  const output = await runCli(conn, env, [
    "split-pane",
    "--pane-id",
    String(paneId),
    "--" + direction,
  ]);
  const created = Number(output.trim().split("\n").pop());
  return Number.isFinite(created) ? created : 0;
}

/** Spawn a new window or tab. `--cwd` is a URI, which the CLI accepts verbatim. */
export async function spawnPane(
  conn: Client,
  env: WeztermEnvironment,
  options: {
    cwd?: string;
    windowId?: number;
    newWindow?: boolean;
  },
): Promise<number> {
  const args = ["spawn"];
  if (options.newWindow) args.push("--new-window");
  else if (options.windowId !== undefined) args.push("--window-id", String(options.windowId));
  if (options.cwd) args.push("--cwd", options.cwd);
  const output = await runCli(conn, env, args.map(quoteArg));
  const created = Number(output.trim().split("\n").pop());
  return Number.isFinite(created) ? created : 0;
}

export function quoteArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function killPane(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
): Promise<void> {
  await runCli(conn, env, ["kill-pane", "--pane-id", String(paneId)]);
}

export async function focusPane(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
): Promise<void> {
  await runCli(conn, env, ["activate-pane", "--pane-id", String(paneId)]);
}

export async function setTabTitle(
  conn: Client,
  env: WeztermEnvironment,
  tabId: number,
  title: string,
): Promise<void> {
  await runCli(conn, env, ["set-tab-title", "--tab-id", String(tabId), quoteArg(title)]);
}

export async function setPaneLabel(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
  label: string,
): Promise<void> {
  await runCli(conn, env, ["set-pane-label", "--pane-id", String(paneId), quoteArg(label)]);
}

/**
 * Send text to a pane.
 *
 * `--no-paste` writes the bytes straight into the program instead of wrapping
 * them in a bracketed paste, which is what you want for "type this and run it".
 * Submitting is `--enter`, not a carriage return in the payload: the CLI delays
 * the Enter so a program that reads the text as a paste does not swallow it.
 */
export async function sendText(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
  text: string,
  submit: boolean,
): Promise<void> {
  const args = ["send-text", "--pane-id", String(paneId)];
  if (submit) args.push("--no-paste", "--enter");
  args.push(quoteArg(text));
  await runCli(conn, env, args);
}

export async function zoomPane(
  conn: Client,
  env: WeztermEnvironment,
  paneId: number,
): Promise<void> {
  await runCli(conn, env, ["zoom-pane", "--pane-id", String(paneId), "--toggle"]);
}
