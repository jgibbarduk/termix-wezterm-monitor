import { useEffect, useRef } from "react";

/**
 * Live change signals for one host, over the plugin's own socket.
 *
 * This is a *hint* channel, never the source of truth: a signal means "the mux
 * changed, re-read it". The tree itself still comes from `cli list` over HTTP, so
 * a dropped socket, a missed message or a host with no stream at all costs only
 * latency, not correctness. Polling stays on underneath for exactly that reason.
 */

export interface MuxSignalHint {
  kind: "shape" | "notice" | "title";
  event: string;
  text?: string;
  paneRef?: string;
}

/** A socket that died without a close event is replaced on this cadence. */
const RECONNECT_MS = 15_000;

/** Set from `activate` with `app.wsUrl`, cleared on deactivate. */
type WsUrl = (
  path: string,
  options?: { origin?: unknown },
) => Promise<{ url: string; protocols?: string[] } | null>;

let wsUrl: WsUrl | null = null;

export function setMuxEventSocket(open: WsUrl | null): void {
  wsUrl = open;
}

/**
 * Subscribe to a host's change signals while `enabled`.
 *
 * `onSignal` is held in a ref, so a caller may pass an inline closure without the
 * socket being torn down and rebuilt on every render.
 */
export function useMuxEvents(options: {
  hostId: number | null;
  enabled: boolean;
  onSignal: (signal: MuxSignalHint) => void;
}): void {
  const { hostId, enabled } = options;
  const handler = useRef(options.onSignal);
  handler.current = options.onSignal;

  useEffect(() => {
    if (hostId === null || !enabled || !wsUrl) return;
    const open = wsUrl;
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const teardown = () => {
      clearTimeout(retry);
      const current = socket;
      if (!current) return;
      socket = null;
      // Detach first: a close handler that fires during teardown must not
      // schedule a reconnect for a view that has gone away.
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close();
      } catch {
        // already closed
      }
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      clearTimeout(retry);
      retry = setTimeout(() => void connect(), RECONNECT_MS);
    };

    async function connect(): Promise<void> {
      if (disposed) return;
      let target: { url: string; protocols?: string[] } | null = null;
      try {
        // Async: it fetches a short-lived ticket from core.
        target = await open(`/events?hostId=${hostId}`);
      } catch {
        target = null;
      }
      // A host with no socket support (an older core) is a permanent "poll
      // instead", not something to retry.
      if (!target || disposed) return;

      try {
        socket = target.protocols
          ? new WebSocket(target.url, target.protocols)
          : new WebSocket(target.url);
      } catch {
        scheduleReconnect();
        return;
      }
      const current = socket;

      current.onmessage = (message) => {
        if (disposed || typeof message.data !== "string") return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(message.data);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== "object") return;
        const record = parsed as Record<string, unknown>;
        // Anything but a change signal (the hello, an error) is not for the view.
        if (record.type !== "signal" || typeof record.kind !== "string") return;
        const kind = record.kind;
        if (kind !== "shape" && kind !== "notice" && kind !== "title") return;
        handler.current({
          kind,
          event: typeof record.event === "string" ? record.event : "",
          text: typeof record.text === "string" ? record.text : undefined,
          paneRef: typeof record.paneRef === "string" ? record.paneRef : undefined,
        });
      };
      current.onclose = () => {
        if (disposed) return;
        socket = null;
        scheduleReconnect();
      };
      // `onerror` is always followed by `onclose`, which owns the reconnect.
      current.onerror = () => {};
    }

    void connect();

    return () => {
      disposed = true;
      teardown();
    };
  }, [hostId, enabled]);
}
