import type { Client } from "ssh2";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { cliCommand, detectEnvironment } from "./wezterm.js";

/**
 * Live change signals from a host's mux, over `cli events`.
 *
 * `cli events` prints one JSON object per line as panes open, close, retitle or
 * finish a program. A browser cannot run it — it is an SSH exec on the host — so
 * the plugin holds one stream per watched host server-side and wakes the open
 * views with a tiny message; the view then re-reads `cli list`.
 *
 * Only the *fact* of a change crosses to the browser. The tree still comes from
 * `cli list`, because `events` carries deltas, not a snapshot, and a re-read is
 * what makes a missed line harmless. A view that gets no stream falls back to
 * its own polling, so streaming is an optimisation and never a requirement.
 */

/** How long one `cli events` process is kept before it is recycled. */
const STREAM_LIFETIME_MS = 10 * 60_000;
/** A stream with no subscriber is closed rather than left holding an SSH channel. */
const IDLE_CLOSE_MS = 30_000;
/**
 * Grace after the last subscriber leaves, before its channel closes. Long enough
 * that a remount or a tab switch does not tear down and reopen a stream, short
 * enough that a closed view is not holding an SSH channel for long.
 */
const EMPTY_GRACE_MS = 3_000;
/**
 * Events that change the shape of the tree, or a label the tree shows. Title
 * churn is handled separately: a spinner in a window title would otherwise wake
 * every view several times a second for a change `cli list` already reports.
 */
const SHAPE_EVENTS: ReadonlySet<string> = new Set([
  "pane_added",
  "pane_removed",
  "pane_label_changed",
  "tab_added",
  "tab_title_changed",
  "workspace_changed",
  "workspace_renamed",
]);
/**
 * Events worth telling the person about rather than just re-reading for. These
 * are the ones `cli list` cannot express at all.
 */
const NOTICE_EVENTS: ReadonlySet<string> = new Set([
  "program_exited",
  "command_finished",
  "bell",
  "notification",
]);
/** Title updates are coalesced this far apart, so a spinner cannot flood a view. */
const TITLE_COALESCE_MS = 2_000;

export interface MuxSignal {
  /** Why the view should re-read: "shape" for the tree, "notice" for a banner. */
  kind: "shape" | "notice" | "title";
  /** The event type, verbatim, for a view that wants to say what happened. */
  event: string;
  /** Present on the notice events that carry one. */
  text?: string;
  /** The pane the event was about, when the CLI named one. */
  paneRef?: string;
}

export type MuxSignalListener = (signal: MuxSignal) => void;

export interface EventWatch {
  /**
   * Listen for changes on one host. Returns the unsubscribe function; the last
   * unsubscribe tears the SSH channel down.
   */
  subscribe: (hostId: number, listener: MuxSignalListener) => () => void;
}

interface Watcher {
  hostId: number;
  listeners: Set<MuxSignalListener>;
  /** Closes the SSH channel, if one was ever opened. */
  closeChannel: () => void;
  lastTouched: number;
  pendingTitle: ReturnType<typeof setTimeout> | undefined;
  /** Set while the watcher has no subscribers and is waiting to close. */
  emptyTimer: ReturnType<typeof setTimeout> | undefined;
}

function lineSink(onLine: (line: string) => void): (chunk: Buffer) => void {
  // A line can straddle two SSH packets, so carry the tail between chunks.
  let carry = "";
  return (chunk) => {
    carry += chunk.toString("utf8");
    let index = carry.indexOf("\n");
    while (index !== -1) {
      const line = carry.slice(0, index).trim();
      carry = carry.slice(index + 1);
      if (line !== "") onLine(line);
      index = carry.indexOf("\n");
    }
    // A pathological line would otherwise grow without bound.
    if (carry.length > 1_000_000) carry = "";
  };
}

/**
 * What a view should do about one line, or null for a line that changes nothing
 * it shows. Unknown types are ignored on purpose: the CLI promises to add event
 * types without removing them, so a plugin that threw on a new one would break
 * on the day ThinkTerm shipped a feature.
 */
export function signalFor(raw: string): MuxSignal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const event = typeof record.type === "string" ? record.type : "";
  if (event === "") return null;

  const paneId = record.pane_id;
  const paneRef =
    typeof paneId === "string"
      ? paneId
      : typeof paneId === "number"
        ? String(paneId)
        : undefined;

  if (SHAPE_EVENTS.has(event)) return { kind: "shape", event, paneRef };
  if (NOTICE_EVENTS.has(event)) {
    const body = record.body ?? record.title ?? record.command;
    return {
      kind: "notice",
      event,
      paneRef,
      text: typeof body === "string" ? body.slice(0, 300) : undefined,
    };
  }
  if (event === "title_changed" || event === "window_title_changed") {
    return { kind: "title", event, paneRef };
  }
  // agent_status, progress, cwd_changed, client_joined and the rest are not
  // tree changes and nothing in the view reads them today.
  return null;
}

/**
 * One watcher per host, shared by every open view of that host.
 *
 * The connection is borrowed through the same pool the routes use, so watching
 * never opens a second SSH session to a host that already has one.
 */
export function createEventWatch(ctx: PluginContext): EventWatch {
  const watchers = new Map<number, Watcher>();
  // Keyed by watcher rather than by host so a restart cannot leave an interval
  // ticking for a stale entry.
  const idleTimers = new Map<Watcher, ReturnType<typeof setInterval>>();

  function forget(hostId: number, entry: Watcher): void {
    entry.listeners.clear();
    entry.closeChannel();
    clearTimeout(entry.pendingTitle);
    clearTimeout(entry.emptyTimer);
    entry.emptyTimer = undefined;
    clearInterval(idleTimers.get(entry));
    idleTimers.delete(entry);
    if (watchers.get(hostId) === entry) watchers.delete(hostId);
  }

  /** Open the stream for `entry`, or leave it closed if the host has no mux. */
  function openStream(hostId: number, entry: Watcher): void {
    void (async () => {
      try {
        const host = await ctx.hosts.get(hostId);
        if (!host || watchers.get(hostId) !== entry) return;
        await ctx.ssh.withConnection<null, Client>(
          host.id,
          {
            pool: "wezterm-monitor",
            purpose: "wezterm",
            overrides: { readyTimeout: 60_000 },
          },
          async (conn) => {
            if (watchers.get(hostId) !== entry) return null;
            const env = await detectEnvironment(conn);
            if (!env) return null;

            const { promise, resolve } = Promise.withResolvers<void>();
            // `events` runs until interrupted, so the channel is the lifetime.
            // `--no-auto-start` matters: every other verb would spawn a mux
            // server on a host that has none, turning "nothing here" into an
            // empty one that then looks healthy.
            conn.exec(
              cliCommand(env, ["--no-auto-start", "events", "--format", "json"]),
              (err, stream) => {
                if (err) return resolve();
                entry.closeChannel = () => {
                  try {
                    stream.close();
                  } catch {
                    // already gone
                  }
                  resolve();
                };

                const emit = (signal: MuxSignal) => {
                  entry.lastTouched = Date.now();
                  for (const target of entry.listeners) {
                    try {
                      target(signal);
                    } catch {
                      // One view failing must not stop the others.
                    }
                  }
                };

                const onLine = lineSink((line) => {
                  const signal = signalFor(line);
                  if (!signal) return;
                  if (signal.kind !== "title") return emit(signal);
                  // Coalesce: one title change per window is enough to make a
                  // view re-read, and a spinner would otherwise flood it.
                  if (entry.pendingTitle) return;
                  entry.pendingTitle = setTimeout(() => {
                    entry.pendingTitle = undefined;
                    emit(signal);
                  }, TITLE_COALESCE_MS);
                  if (typeof entry.pendingTitle.unref === "function") {
                    entry.pendingTitle.unref();
                  }
                });

                stream.on("data", onLine);
                // Drained, not read: a stderr buffer left unread would block the
                // remote process once the pipe filled. Not every stream object
                // has `resume`, so this is best-effort rather than assumed.
                (stream.stderr as { resume?: () => void } | undefined)?.resume?.();
                stream.on("close", () => resolve());
                stream.on("error", () => resolve());
              },
            );
            await promise;
            return null;
          },
        );
      } catch {
        // A host with no mux, or a dropped connection: the view polls instead,
        // and the next subscribe tries again.
      } finally {
        // The stream ended (mux restarted, host closed it, lifetime up). Drop
        // the watcher so the next subscribe opens a fresh one.
        if (watchers.get(hostId) === entry) forget(hostId, entry);
      }
    })().catch(() => forget(hostId, entry));
  }

  function subscribe(hostId: number, listener: MuxSignalListener): () => void {
    let entry = watchers.get(hostId);
    const isNew = entry === undefined;
    if (!entry) {
      entry = {
        hostId,
        listeners: new Set(),
        closeChannel: () => {},
        lastTouched: Date.now(),
        pendingTitle: undefined,
        emptyTimer: undefined,
      };
      watchers.set(hostId, entry);
    }
    entry.listeners.add(listener);
    entry.lastTouched = Date.now();
    // A subscriber arriving inside the grace period keeps the stream alive.
    clearTimeout(entry.emptyTimer);
    entry.emptyTimer = undefined;

    if (isNew) {
      // A view can vanish without unwinding, so an idle watcher closes itself.
      const idle = setInterval(() => {
        if (Date.now() - entry.lastTouched > IDLE_CLOSE_MS) forget(hostId, entry);
      }, 5_000);
      if (typeof idle.unref === "function") idle.unref();
      idleTimers.set(entry, idle);
      openStream(hostId, entry);
    }

    const watched = entry;
    return () => {
      watched.listeners.delete(listener);
      if (watched.listeners.size > 0) return;
      watched.lastTouched = Date.now();
      const closing = watched;
      watched.emptyTimer = setTimeout(() => {
        closing.emptyTimer = undefined;
        // Only if nobody came back: a remount inside the grace must win.
        if (closing.listeners.size === 0) forget(closing.hostId, closing);
      }, EMPTY_GRACE_MS);
      if (typeof watched.emptyTimer.unref === "function") watched.emptyTimer.unref();
    };
  }

  return { subscribe };
}
