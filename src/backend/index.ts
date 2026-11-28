import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import { createEventWatch } from "./events.js";
import { registerOperations } from "./operations.js";
import { createWeztermRoutes } from "./routes.js";
import { createSummaryCache } from "./summary.js";

/**
 * WezTerm Monitor keeps no tables. Everything it reports is read live from the
 * mux server on the host, so there is no state to migrate, sync or clean up.
 */
export async function activate(ctx: PluginContext) {
  const summary = createSummaryCache(ctx);
  const router = ctx.http.router<Router>();
  const events = createEventWatch(ctx);
  createWeztermRoutes(ctx, router, summary, events);

  /**
   * One socket per open view, carrying a short message when the mux on a host
   * changes: `{ type: "hello" | "signal" | "unavailable" }`.
   *
   * The view asks for its host with `?hostId=`, so one route serves every host
   * rather than one route per host id. The socket only ever says *something*
   * changed — the tree still comes from `cli list` over HTTP, which keeps a
   * missed message from becoming a missed pane.
   */
  ctx.ws.route("/events", (connection) => {
    const socket = connection.socket as {
      send: (data: string) => void;
      close: () => void;
      on: (event: string, handler: () => void) => void;
      readyState?: number;
    };
    const request = connection.request as { url?: string; headers?: Record<string, unknown> } | undefined;
    const rawUrl = request?.url ?? "";
    const hostId = Number(new URL(rawUrl, "http://localhost").searchParams.get("hostId"));
    if (!Number.isInteger(hostId) || hostId <= 0) {
      socket.send(JSON.stringify({ type: "error", error: "hostId is required" }));
      socket.close();
      return;
    }

    let closed = false;
    const send = (payload: unknown) => {
      if (closed) return;
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        closed = true;
      }
    };

    send({ type: "hello", hostId });

    const unsubscribe = events.subscribe(hostId, (signal) => {
      // An expired session must not keep being served, even on an open socket.
      if (!connection.isDataUnlocked()) {
        closed = true;
        unsubscribe();
        socket.close();
        return;
      }
      send({ type: "signal", ...signal });
    });

    socket.on("close", () => {
      closed = true;
      unsubscribe();
    });
    socket.on("error", () => {
      closed = true;
      unsubscribe();
    });
  });

  registerOperations(ctx, summary);

  ctx.log.info("WezTerm Monitor routes mounted at /plugin-api/wezterm-monitor");
}

export async function deactivate() {
  // Everything was registered through ctx and is disposed by core.
}
