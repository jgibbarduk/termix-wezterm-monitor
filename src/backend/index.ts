import type { Router } from "express";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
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
  createWeztermRoutes(ctx, router, summary);
  registerOperations(ctx, summary);

  ctx.log.info("WezTerm Monitor routes mounted at /plugin-api/wezterm-monitor");
}

export async function deactivate() {
  // Everything was registered through ctx and is disposed by core.
}
