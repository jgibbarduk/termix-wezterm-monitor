import type { Client } from "ssh2";
import type { PluginContext } from "@termix-ssh/plugin-sdk/backend";
import type { WeztermEnvironment } from "./wezterm.js";
import { detectEnvironment, parsePanes, runCli } from "./wezterm.js";

/**
 * A cheap, cached answer to "how many panes does this host have right now".
 *
 * The pane count backs a dashboard signal and a host badge, both of which poll.
 * Running `cli list` for every poll of every host would keep idle connections
 * busy for no new information, so results are held briefly and the fan-out is
 * bounded the way the tmux plugin does it.
 */
const CACHE_MS = 60_000;
/** How many hosts /summary probes at once, so 40 hosts is not 40 handshakes. */
export const SUMMARY_CONCURRENCY = 4;

export interface HostSummary {
  hostId: number;
  checkedAt: string;
  available: boolean;
  panes: number;
  flavour: WeztermEnvironment["flavour"] | null;
  error?: string;
}

/** Run `fn` over `items` with at most `limit` in flight, keeping input order. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

export interface SummaryCache {
  check(hostId: number): Promise<HostSummary>;
  invalidate(hostId: number): void;
}

export function createSummaryCache(ctx: PluginContext): SummaryCache {
  const cache = new Map<number, HostSummary>();
  const inFlight = new Map<number, Promise<HostSummary>>();
  // Bumped by invalidate so a load that started before a mutation cannot write
  // its pre-mutation count back into the cache.
  const generation = new Map<number, number>();

  async function load(hostId: number): Promise<HostSummary> {
    const checkedAt = new Date().toISOString();
    try {
      const host = await ctx.hosts.get(hostId);
      if (!host) {
        return { hostId, checkedAt, available: false, panes: 0, flavour: null, error: "Host not found" };
      }
      return await ctx.ssh.withConnection<HostSummary, Client>(
        host.id,
        { pool: "wezterm-monitor", purpose: "wezterm", overrides: { readyTimeout: 60_000 } },
        async (conn) => {
          const env = await detectEnvironment(conn);
          if (!env) {
            return { hostId, checkedAt, available: false, panes: 0, flavour: null };
          }
          const panes = parsePanes(await runCli(conn, env, ["list", "--format", "json"]));
          return { hostId, checkedAt, available: true, panes: panes.length, flavour: env.flavour };
        },
      );
    } catch (error) {
      return {
        hostId,
        checkedAt,
        available: false,
        panes: 0,
        flavour: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    async check(hostId: number) {
      const cached = cache.get(hostId);
      if (cached && Date.now() - Date.parse(cached.checkedAt) < CACHE_MS) return cached;

      const running = inFlight.get(hostId);
      if (running) return running;

      const startedAt = generation.get(hostId) ?? 0;
      const job = load(hostId)
        .then((summary) => {
          if ((generation.get(hostId) ?? 0) === startedAt) cache.set(hostId, summary);
          return summary;
        })
        .finally(() => inFlight.delete(hostId));
      inFlight.set(hostId, job);
      return job;
    },
    invalidate(hostId: number) {
      cache.delete(hostId);
      generation.set(hostId, (generation.get(hostId) ?? 0) + 1);
    },
  };
}

