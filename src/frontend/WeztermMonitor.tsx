import { useMemo, useState } from "react";
import {
  useHost,
  usePermission,
  useTabs,
  useToast,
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
import { useMuxEvents } from "./use-mux-events.js";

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
  const toast = useToast();
  const tabs = useTabs();
  const allowed = usePermission("use");
  const [selected, setSelected] = useState<WeztermPane | null>(null);
  const host = useHost(hostId ?? undefined);

  const { data, error, loading, reload } = usePolling(
    () => (hostId === null ? Promise.resolve(null) : fetchOverview(hostId)),
    // Slower than the old 5 s tick on purpose: the event stream below wakes the
    // view the moment the mux changes, so this is only the safety net for a
    // host with no stream, a dropped socket, or a missed message.
    { visible: isVisible && allowed, intervalMs: 15_000, key: hostId },
  );

  const [streamNotice, setStreamNotice] = useState<string | null>(null);

  // Live hints from the host's mux. A change signal re-reads the tree now
  // instead of waiting for the next poll; a notice is something `cli list`
  // cannot express at all (a program exiting, a bell).
  useMuxEvents({
    hostId,
    enabled: isVisible && allowed,
    onSignal: (signal) => {
      if (signal.kind === "notice") {
        setStreamNotice(signal.text ?? signal.event);
        return;
      }
      reload();
    },
  });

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
          <span className="flex items-center gap-2">
            {streamNotice && (
              <button
                type="button"
                onClick={() => setStreamNotice(null)}
                className="max-w-[16rem] truncate rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                title={streamNotice}
              >
                {streamNotice}
              </button>
            )}
            <span className="text-[10px] text-muted-foreground" title={environmentLabel}>
              {environmentLabel}
            </span>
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
                    // `terminal.open` is an action the SSH Terminal plugin
                    // answers, not core. Calling it directly means the button
                    // does nothing wherever that plugin does not register it,
                    // so open the tab through the shell API instead: it is
                    // core, takes the host record, and needs no other plugin.
                    if (!host) return;
                    try {
                      tabs.openTab(host, "terminal", {
                        label: paneName(liveSelected),
                        forceNewTab: true,
                      });
                    } catch (error) {
                      toast.error(error instanceof Error ? error.message : String(error));
                    }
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
