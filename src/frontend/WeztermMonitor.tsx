import { useMemo, useState } from "react";
import {
  invokeAction,
  useHost,
  usePermission,
  useTranslation,
} from "@termix-ssh/plugin-sdk/frontend";
import { LoadingState } from "@termix-ssh/plugin-sdk/ui";
import { PanePreview } from "./PanePreview.js";
import { SessionTree } from "./SessionTree.js";
import {
  fetchOverview,
  paneName,
  type WeztermPane,
} from "./api.js";
import { usePolling } from "./use-polling.js";

/**
 * The monitor itself, shared by the tab and the companion panel.
 *
 * `hostId` is fixed by the caller: the tab picks one from the host menu, the
 * panel is handed the host of the terminal beside it. Attaching opens a normal
 * Termix SSH terminal — a WezTerm pane lives on the desktop there, not in
 * Termix, so "attach" means "connect to that machine", exactly as the tmux
 * plugin does with `tmuxSession`.
 */
export function WeztermMonitor({
  hostId,
  isVisible,
  compact = false,
}: {
  hostId: number | null;
  isVisible: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const allowed = usePermission("use");
  const [selected, setSelected] = useState<WeztermPane | null>(null);
  const host = useHost(hostId ?? undefined);

  const { data, error, loading, reload } = usePolling(
    () => (hostId === null ? Promise.resolve(null) : fetchOverview(hostId)),
    { visible: isVisible && allowed, key: hostId },
  );

  // A kill or a pane closing elsewhere leaves the selection pointing at a
  // pane that no longer exists; drop it rather than polling a dead id.
  const liveSelected =
    selected && data
      ? (data.windows
          .flatMap((window) => window.tabs.flatMap((tab) => tab.panes))
          .find((pane) => pane.paneRef === selected.paneRef) ?? null)
      : selected;

  const flavour = data?.environment.flavour;
  const total = data?.totalPanes ?? 0;

  const environmentLabel = useMemo(() => {
    if (!data) return "";
    return `${data.environment.flavour} ${data.environment.version.replace(/^\S+\s*/, "")}`.trim();
  }, [data]);

  if (!allowed) {
    return <p className="p-4 text-sm text-muted-foreground">{t("status.noPermission")}</p>;
  }

  if (hostId === null) {
    return <p className="p-4 text-sm text-muted-foreground">{t("tab.pickHost")}</p>;
  }

  if (loading && !data) {
    return <LoadingState label={t("status.loading")} />;
  }

  if (error && !data) {
    return <p className="p-4 text-sm text-destructive">{error}</p>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!compact && (
        <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
          <span className="text-xs text-muted-foreground">
            {total} {t("status.panes")}
            {flavour ? ` · ${flavour}` : ""}
          </span>
          <span className="text-[10px] text-muted-foreground" title={environmentLabel}>
            {environmentLabel}
          </span>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 w-1/2 overflow-auto border-r border-border">
          <SessionTree
            hostId={hostId}
            windows={data?.windows ?? []}
            selectedPaneId={liveSelected?.paneRef ?? null}
            onSelect={setSelected}
            onChanged={reload}
          />
        </div>
        <div className="min-h-0 w-1/2">
          {liveSelected ? (
            <div className="flex h-full min-h-0 flex-col">
              <PanePreview
                hostId={hostId}
                paneRef={liveSelected.paneRef}
                visible={isVisible}
              />
              <div className="border-t border-border p-2">
                <button
                  type="button"
                  className="w-full rounded-md border border-border px-2 py-1 text-xs hover:bg-accent"
                  onClick={() => {
                    // Hand off to the SSH terminal plugin: it knows how to open
                    // a tab for this host, and this plugin never opens raw SSH.
                    // The reference passes the host record; ssh-terminal reads
                    // its id, so a real record is both safer and untyped-cast free.
                    if (!host) return;
                    void invokeAction("terminal.open", host as never, {
                      label: paneName(liveSelected),
                    }).catch(() => undefined);
                  }}
                >
                  {t("actions.openTerminal")}
                </button>
              </div>
            </div>
          ) : (
            <p className="p-4 text-xs text-muted-foreground">{t("tab.empty")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
