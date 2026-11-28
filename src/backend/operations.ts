import type {
  PluginContext,
  PluginOperationContext,
} from "@termix-ssh/plugin-sdk/backend";
import { listPanes, withWezterm, killPane } from "./hosts.js";
import { isPaneRef } from "./wezterm.js";
import type { SummaryCache } from "./summary.js";

async function hostOf(ctx: PluginContext, context: PluginOperationContext) {
  if (context.hostId === undefined) throw new Error("This needs a host");
  const host = await ctx.hosts.get(context.hostId);
  if (!host) throw new Error("Host not found");
  return host;
}

/**
 * What WezTerm Monitor offers the rest of Termix: two reads and one destructive
 * action, matching contributes.operations in the manifest. The operations
 * surface is how the assistant, the MCP server and Automations reach this
 * plugin; the UI never needs them.
 */
export function registerOperations(
  ctx: PluginContext,
  summary: SummaryCache,
): void {
  if (typeof ctx.operations?.register !== "function") return;

  ctx.operations.register("wezterm-monitor.list-panes", {
    run: async (_input, context) => {
      const host = await hostOf(ctx, context);
      const panes = await withWezterm(ctx, host, (conn, env) => listPanes(conn, env));
      const rows = panes.map((pane) => ({
        paneId: pane.paneId,
        title: pane.label || pane.title || `pane ${pane.paneId}`,
        workspace: pane.workspace,
        cwd: pane.cwd,
        state: pane.isActive ? "active" : "idle",
        windowId: pane.windowId,
        tabId: pane.tabId,
        zoomed: pane.isZoomed,
      }));
      return { summary: `${rows.length} panes`, data: { rows } };
    },
  });

  ctx.operations.register("wezterm-monitor.pane-count", {
    run: async (_input, context) => {
      if (context.hostId === undefined) throw new Error("This needs a host");
      const result = await summary.check(context.hostId);
      if (result.error) throw new Error(result.error);
      return {
        summary: `${result.panes} panes`,
        data: {
          value: result.panes,
          label: result.available ? `${result.flavour ?? "wezterm"} running` : "No mux server",
        },
      };
    },
  });

  ctx.operations.register("wezterm-monitor.kill-pane", {
    describe: (_input, context) =>
      `Would close the WezTerm pane ${context.resourceKey}`,
    run: async (_input, context) => {
      // Validate the string form first: Number("") is 0, which is a valid pane
      // id, so an empty resource key would otherwise close pane 0. A remote
      // pane arrives as "MACHINE/ID".
      const paneRef = String(context.resourceKey ?? "");
      if (!isPaneRef(paneRef)) throw new Error("Invalid pane id");
      const host = await hostOf(ctx, context);
      await withWezterm(ctx, host, (conn, env) => killPane(conn, env, paneRef));
      summary.invalidate(host.id);
      return { summary: `Closed pane ${paneRef}`, changed: true };
    },
  });
}
