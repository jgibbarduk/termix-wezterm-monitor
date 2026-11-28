import { useEffect, useState } from "react";
import {
  useCurrentUser,
  useTranslation,
  type PluginApiClient,
} from "@termix-ssh/plugin-sdk/frontend";

/**
 * Poll a fetcher while the component is visible.
 *
 * The tmux plugin polls every few seconds because tmux state changes under
 * you. A WezTerm mux changes the same way (a pane closes, a tab is made), so
 * the same cadence fits. `visible` comes from the tab, so a hidden tab costs
 * nothing.
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  options: { visible: boolean; intervalMs?: number; key?: unknown },
): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const { visible, intervalMs = 5_000, key } = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick() {
      try {
        const next = await fetcher();
        if (!cancelled) {
          setData(next);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
      if (!cancelled && visible) {
        timer = setTimeout(tick, intervalMs);
      }
    }

    // A hidden view costs nothing, not even the first fetch.
    if (!visible) {
      setLoading(false);
      return;
    }

    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `key` stands in for whatever the caller depends on; a fixed-length list
    // is required here, which a spread of caller deps would break.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, intervalMs, nonce, key]);

  return { data, error, loading, reload: () => setNonce((value) => value + 1) };
}

export { useTranslation, useCurrentUser };
export type { PluginApiClient };
