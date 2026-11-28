import type { Router, Request, Response } from "express";
import type { Client } from "ssh2";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  WeztermUnavailableError,
  focusPane,
  killPane,
  listPanes,
  paneTextFor,
  paneTree,
  sendText,
  setPaneLabel,
  setTabTitle,
  spawnPane,
  splitPane,
  withWezterm,
  zoomPane,
} from "./hosts.js";
import { isPaneId, isPaneRef, type WeztermEnvironment } from "./wezterm.js";
import { mapLimit, SUMMARY_CONCURRENCY, type SummaryCache } from "./summary.js";

const MAX_TEXT_LINES = 2000;
/** A keystroke send is a line or a paste, never a file. */
const MAX_SEND_BYTES = 64 * 1024;
const DEFAULT_TEXT_LINES = 200;

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One status per failure class, so the UI can say something useful instead of
 * showing a raw ssh2 message.
 */
function sendError(res: Response, error: unknown): void {
  if (error instanceof WeztermUnavailableError) {
    res.status(409).json({ error: error.message, code: error.code });
    return;
  }
  const message = toMessage(error);
  if (/not found|Host not found/i.test(message)) {
    res.status(404).json({ error: message });
    return;
  }
  if (/permission|denied/i.test(message)) {
    res.status(403).json({ error: message });
    return;
  }
  res.status(500).json({ error: message });
}

/** Parse a host id from the route and reject anything that is not a positive integer. */
function hostIdOf(req: Request): number | null {
  const raw = req.params.hostId;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * A pane route accepts a numeric id or a "MACHINE/ID" reference for a pane on
 * another server. Both are validated before they reach a CLI flag.
 */
function paneRefOf(req: Request): string | null {
  const raw = req.params.paneId ?? req.body?.paneId;
  if (raw === undefined || raw === null) return null;
  const value = String(raw);
  if (!isPaneRef(value)) return null;
  if (value.includes("/")) return value;
  return isPaneId(value) ? String(Number(value)) : null;
}

/** Load the host, then run `fn` with a live connection and detected environment. */
async function withHost<T>(
  ctx: PluginContext,
  hostId: number,
  fn: (conn: Client, env: WeztermEnvironment) => Promise<T>,
): Promise<T> {
  const host = await ctx.hosts.get(hostId);
  if (!host) throw new Error("Host not found");
  return withWezterm(ctx, host, fn);
}

export function createWeztermRoutes(
  ctx: PluginContext,
  router: Router,
  summary: SummaryCache,
): void {
  /**
   * The whole monitor view for one host: windows, tabs, panes and which
   * flavour answered. This is the call the tab makes when it opens and on
   * each refresh.
   */
  router.get("/:hostId/overview", async (req, res) => {
    const hostId = hostIdOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    try {
      const result = await withHost(ctx, hostId, (conn, env) => paneTree(conn, env));
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  /** Just the pane list, for the operations surface and the panel. */
  router.get("/:hostId/panes", async (req, res) => {
    const hostId = hostIdOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    try {
      const panes = await withHost(ctx, hostId, (conn, env) => listPanes(conn, env));
      res.json({ panes });
    } catch (error) {
      sendError(res, error);
    }
  });

  /** A slice of a pane's text, for the live preview. */
  router.get("/:hostId/panes/:paneId/text", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });

    // html carries the pane's colours and styles; text is the plain grid.
    const format = req.query.format === "html" ? "html" : "text";
    const requested = Number(req.query.lines);
    const lines = Number.isInteger(requested) && requested > 0
      ? Math.min(requested, MAX_TEXT_LINES)
      : DEFAULT_TEXT_LINES;

    try {
      const text = await withHost(ctx, hostId, (conn, env) =>
        paneTextFor(conn, env, paneRef, lines, format),
      );
      res.json({ paneRef, lines, format, text });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/split", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });
    const direction = req.body?.direction === "bottom" ? "bottom" : "right";

    try {
      const created = await withHost(ctx, hostId, (conn, env) =>
        splitPane(conn, env, paneRef, direction),
      );
      summary.invalidate(hostId);
      res.json({ paneId: created });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/spawn", async (req, res) => {
    const hostId = hostIdOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });

    const body = req.body as {
      cwd?: unknown;
      windowId?: unknown;
      newWindow?: unknown;
    };
    const cwd = typeof body?.cwd === "string" && body.cwd ? body.cwd : undefined;
    // Window ids start at 0 in WezTerm, so only reject what is not a number.
    const requestedWindow = body?.windowId;
    const windowId =
      requestedWindow === undefined || requestedWindow === null || requestedWindow === ""
        ? undefined
        : Number.isInteger(Number(requestedWindow)) && Number(requestedWindow) >= 0
          ? Number(requestedWindow)
          : undefined;
    const newWindow = body?.newWindow === true;

    try {
      const created = await withHost(ctx, hostId, (conn, env) =>
        spawnPane(conn, env, { cwd, windowId, newWindow }),
      );
      summary.invalidate(hostId);
      res.json({ paneId: created });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/panes/:paneId/kill", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });

    try {
      await withHost(ctx, hostId, (conn, env) => killPane(conn, env, paneRef));
      summary.invalidate(hostId);
      res.json({ killed: paneRef });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/panes/:paneId/focus", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });

    try {
      await withHost(ctx, hostId, (conn, env) => focusPane(conn, env, paneRef));
      res.json({ focused: paneRef });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/panes/:paneId/label", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });
    const label = typeof req.body?.label === "string" ? req.body.label.slice(0, 120) : "";

    try {
      await withHost(ctx, hostId, (conn, env) => setPaneLabel(conn, env, paneRef, label));
      res.json({ paneRef, label });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/tabs/:tabId/title", async (req, res) => {
    const hostId = hostIdOf(req);
    const tabId = Number(req.params.tabId);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (!Number.isInteger(tabId) || tabId < 0) {
      return res.status(400).json({ error: "Invalid tab id" });
    }
    const title = typeof req.body?.title === "string" ? req.body.title.slice(0, 120) : "";

    try {
      await withHost(ctx, hostId, (conn, env) => setTabTitle(conn, env, tabId, title));
      res.json({ tabId, title });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/panes/:paneId/send", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });
    const text = typeof req.body?.text === "string" ? req.body.text : null;
    if (text === null) return res.status(400).json({ error: "Missing text" });
    if (text.length > MAX_SEND_BYTES) {
      return res.status(413).json({ error: "Text is too long" });
    }
    const submit = req.body?.submit === true;

    try {
      await withHost(ctx, hostId, (conn, env) => sendText(conn, env, paneRef, text, submit));
      res.json({ sent: true });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.post("/:hostId/panes/:paneId/zoom", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });

    try {
      await withHost(ctx, hostId, (conn, env) => zoomPane(conn, env, paneRef));
      res.json({ paneRef });
    } catch (error) {
      sendError(res, error);
    }
  });

  /** Pane counts for every host the user can see, for the dashboard card. */
  router.get("/summary", async (req, res) => {
    try {
      const hosts = await ctx.hosts.list();
      const rows = await mapLimit(hosts, SUMMARY_CONCURRENCY, async (host) => {
          const result = await summary.check(host.id);
          return {
            hostId: host.id,
            name: host.name,
            available: result.available,
            panes: result.panes,
            error: result.error,
          };
        },
      );
      res.json({ hosts: rows });
    } catch (error) {
      sendError(res, error);
    }
  });

}
