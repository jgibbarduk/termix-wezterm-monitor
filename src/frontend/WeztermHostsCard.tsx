import { PanelsTopLeft } from "lucide-react";
import {
  useTranslation,
  type DashboardCardProps,
} from "@termix-ssh/plugin-sdk/frontend";
import { LoadingState } from "@termix-ssh/plugin-sdk/ui";
import { usePermission } from "@termix-ssh/plugin-sdk/frontend";
import { fetchSummary, type HostSummaryRow } from "./api.js";
import { usePolling } from "./use-polling.js";

/**
 * A small card listing hosts with a WezTerm mux server and how many panes are
 * open on each. Clicking one opens the monitor tab pointed at that host.
 */
export function WeztermHostsCard({ isVisible, shell }: DashboardCardProps) {
  const { t } = useTranslation();
  const allowed = usePermission("use");
  const { data, loading, error } = usePolling(() => fetchSummary(), {
    visible: isVisible && allowed,
    intervalMs: 60_000,
  });

  if (!allowed) {
    return <p className="p-3 text-xs text-muted-foreground">{t("status.noPermission")}</p>;
  }

  if (loading && !data) {
    return <LoadingState label={t("status.loading")} compact />;
  }
  if (error) {
    return <p className="p-3 text-xs text-destructive">{error}</p>;
  }

  const rows: HostSummaryRow[] = data ?? [];
  const available = rows.filter((row) => row.available);

  if (available.length === 0) {
    return <p className="p-3 text-xs text-muted-foreground">{t("status.noMux")}</p>;
  }

  return (
    <div className="flex flex-col divide-y divide-border">
      {available.map((row) => (
        <button
          key={row.hostId}
          type="button"
          onClick={() =>
            shell.openSingletonTab("wezterm_monitor", {
              data: { hostId: row.hostId, hostRequest: Date.now() },
            })
          }
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/30"
        >
          <PanelsTopLeft className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-xs">{row.name}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {row.panes} {t("status.panes")}
          </span>
        </button>
      ))}
    </div>
  );
}

export { useTranslation };
