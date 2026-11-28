import type { Router, Request, Response } from "express";
import type { Client } from "ssh2";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import {
  WeztermUnavailableError,
  activatePaneDirection,
  activePane,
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
import type { EventWatch } from "./events.js";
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
  events: EventWatch,
): void {
  // `use` is declared in the manifest and granted to admin and user. The
  // frontend hides the UI for anyone without it, but hiding is not gating: a
  // frame can still call these routes, so every one of them answers 403 first.
  // The guide writes this cast: a PluginMiddleware is the same handler Express
  // takes, but the SDK types it against its own Router shape.
  router.use(ctx.rbac.require("use") as never);

  /**
   * The whole monitor view for one host: windows, tabs, panes and which
   * flavour answered. This is the call the tab makes when it opens and on
   * each refresh.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/overview:
   *   get:
   *     summary: Every window, tab and pane on one host
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The pane tree, the detected binary and socket, and the pane count
   *       400:
   *         description: Invalid host id
   *       403:
   *         description: No wezterm-monitor.use permission, or no access to the host
   *       404:
   *         description: Host not found
   *       409:
   *         description: The host has no running WezTerm or ThinkTerm mux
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

  /**
   * Just the pane list, for the operations surface and the panel.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes:
   *   get:
   *     summary: List the panes on one host
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The panes, each with its id, tab, window, cwd and state
   *       400:
   *         description: Invalid host id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * A slice of a pane's text, for the live preview.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/text:
   *   get:
   *     summary: Read a pane's recent text
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         description: A pane id, or `MACHINE/ID` for a pane on another server
   *         schema:
   *           type: string
   *       - in: query
   *         name: lines
   *         schema:
   *           type: integer
   *           default: 200
   *           maximum: 2000
   *       - in: query
   *         name: format
   *         description: "`vt` keeps the colour escape sequences; `text` strips them"
   *         schema:
   *           type: string
   *           enum: [text, vt]
   *           default: text
   *     responses:
   *       200:
   *         description: The text, its format and the line count
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
  router.get("/:hostId/panes/:paneId/text", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });

    // vt keeps the escape sequences that colour the text; text is the plain
    // grid. Neither is markup, so nothing the pane printed is ever parsed.
    const format = req.query.format === "vt" ? "vt" : "text";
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/split:
   *   post:
   *     summary: Split a pane
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               paneId:
   *                 type: string
   *               direction:
   *                 type: string
   *                 enum: [right, bottom]
   *                 default: right
   *     responses:
   *       200:
   *         description: The new pane's id
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/spawn:
   *   post:
   *     summary: Open a new window or tab
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               cwd:
   *                 type: string
   *                 description: A URI the CLI accepts verbatim
   *               windowId:
   *                 type: integer
   *               newWindow:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: The new pane's id
   *       400:
   *         description: Invalid host id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/kill:
   *   post:
   *     summary: Close a pane
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The pane that was closed
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or less than edit access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/focus:
   *   post:
   *     summary: Focus a pane
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The pane that took focus
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/label:
   *   post:
   *     summary: Set a pane's label
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               label:
   *                 type: string
   *                 description: Empty clears the label
   *     responses:
   *       200:
   *         description: The pane and its new label
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/tabs/{tabId}/title:
   *   post:
   *     summary: Rename a tab
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: tabId
   *         required: true
   *         schema:
   *           type: integer
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               title:
   *                 type: string
   *     responses:
   *       200:
   *         description: The tab and its new title
   *       400:
   *         description: Invalid host or tab id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/send:
   *   post:
   *     summary: Send text to a pane
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [text]
   *             properties:
   *               text:
   *                 type: string
   *               submit:
   *                 type: boolean
   *                 description: Press Enter after the text, as `send-text --enter` does
   *     responses:
   *       200:
   *         description: The text was sent
   *       400:
   *         description: Invalid host or pane id, or missing text
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   *       413:
   *         description: The text is longer than 64 KiB
   */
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

  /**
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/zoom:
   *   post:
   *     summary: Toggle a pane's zoom
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The pane whose zoom was toggled
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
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

  /**
   * The pane the mux has focused. A terminal toolbar is not a pane, so it has
   * no `$WEZTERM_PANE` to act on; this is how it asks which pane the user means.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/active-pane:
   *   get:
   *     summary: The pane the mux currently has focused
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The focused pane, or null when none is focused
   *       400:
   *         description: Invalid host id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux, or no pane has focus
   */
  router.get("/:hostId/active-pane", async (req, res) => {
    const hostId = hostIdOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });

    try {
      const pane = await withHost(ctx, hostId, (conn, env) => activePane(conn, env));
      res.json({ pane });
    } catch (error) {
      sendError(res, error);
    }
  });

  /**
   * Move the mux's focus to the next or previous pane, as tmux's bar does.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/panes/{paneId}/activate:
   *   post:
   *     summary: Focus an adjacent pane
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *       - in: path
   *         name: paneId
   *         required: true
   *         schema:
   *           type: string
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               direction:
   *                 type: string
   *                 enum: [Next, Prev, Up, Down, Left, Right]
   *                 default: Next
   *     responses:
   *       200:
   *         description: The pane it moved from and the direction
   *       400:
   *         description: Invalid host or pane id
   *       403:
   *         description: No permission, or no access to the host
   *       409:
   *         description: The host has no running mux
   */
  router.post("/:hostId/panes/:paneId/activate", async (req, res) => {
    const hostId = hostIdOf(req);
    const paneRef = paneRefOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });
    if (paneRef === null) return res.status(400).json({ error: "Invalid pane id" });
    const requested = req.body?.direction;
    const direction =
      requested === "Prev" || requested === "Up" || requested === "Down" ||
      requested === "Left" || requested === "Right"
        ? requested
        : "Next";

    try {
      await withHost(ctx, hostId, (conn, env) =>
        activatePaneDirection(conn, env, paneRef, direction),
      );
      res.json({ from: paneRef, direction });
    } catch (error) {
      sendError(res, error);
    }
  });

  /**
   * Whether live events are available for this host, so a view knows whether to
   * listen or fall back to polling. A host with no mux answers `streaming:
   * false` rather than failing: polling still works there.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/{hostId}/events-status:
   *   get:
   *     summary: Whether the live event stream is available for one host
   *     tags:
   *       - WezTerm Monitor
   *     parameters:
   *       - in: path
   *         name: hostId
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: The host id, whether events can stream (and why not), and the socket path
   *       400:
   *         description: Invalid host id
   *       403:
   *         description: No permission, or no access to the host
   */
  router.get("/:hostId/events-status", async (req, res) => {
    const hostId = hostIdOf(req);
    if (hostId === null) return res.status(400).json({ error: "Invalid host id" });

    // `cli events` is ThinkTerm's, not WezTerm's, so stock WezTerm gets an
    // honest "no" and the view keeps polling. A host that cannot be reached at
    // all is also a "no" rather than an error: the caller only wants to know
    // which transport to use, and an unreachable host is not the question.
    let streaming = false;
    let reason: string | undefined;
    try {
      streaming = await withHost(ctx, hostId, async (_conn, env) =>
        env.flavour === "thinkterm",
      );
      if (!streaming) reason = "Streaming needs ThinkTerm; this host runs WezTerm.";
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    res.json({
      hostId,
      streaming,
      ...(reason ? { reason } : {}),
      socket: "/plugin-ws/wezterm-monitor/events",
    });
  });

  /**
   * Pane counts for every host the user can see, for the dashboard card.
   *
   * @openapi
   * /plugin-api/wezterm-monitor/summary:
   *   get:
   *     summary: Pane counts for every host the caller can see
   *     tags:
   *       - WezTerm Monitor
   *     responses:
   *       200:
   *         description: One row per host, with availability, pane count and any error
   *       403:
   *         description: No wezterm-monitor.use permission
   */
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
