import { PanelsTopLeft } from "lucide-react";
import type { TabProps, TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { setWeztermApi } from "./api.js";
import { setMuxEventSocket } from "./use-mux-events.js";
import { WeztermMonitor } from "./WeztermMonitor.js";
import { HostWeztermMonitorSection } from "./HostWeztermMonitorSection.js";
import { WeztermPanel, useWeztermCompanionDefaults } from "./WeztermPanel.js";
import { WeztermHostsCard } from "./WeztermHostsCard.js";
import { registerTerminalToolbar } from "./TerminalToolbar.js";

const VIEW_ID = "wezterm_monitor";

function WeztermTab({ tab, isVisible }: TabProps) {
  // A host page embeds this tab with its host and no data.
  const hostId =
    (tab.data?.hostId as number | undefined) ??
    (tab.host ? Number(tab.host.id) : undefined) ??
    null;
  return <WeztermMonitor hostId={hostId} isVisible={isVisible} />;
}

function weztermEnabled(host: { pluginSettings?: Record<string, unknown> } | undefined): boolean {
  const settings = host?.pluginSettings?.["wezterm-monitor"] as
    | { enableWeztermMonitor?: boolean }
    | undefined;
  return settings?.enableWeztermMonitor === true;
}

export function activate(app: TermixApp): void {
  setWeztermApi(app.api);
  // The socket opener is async and per call; a component reaches it through
  // this module rather than through `app`, which a view never sees.
  setMuxEventSocket(app.wsUrl);
  app.onDispose(() => {
    setWeztermApi(null);
    setMuxEventSocket(null);
  });

  app.registerTab(VIEW_ID, WeztermTab, {
    icon: PanelsTopLeft,
    titleKey: "nav.weztermMonitor",
    singleton: true,
    hostless: true,
    persistent: true,
  });

  app.registerDashboardCard({
    id: "wezterm-hosts",
    titleKey: "card.title",
    defaultPanel: "side",
    defaultHeight: 220,
    frame: "framed",
    component: WeztermHostsCard,
  });

  app.registerHostAction({
    id: "wezterm_monitor",
    titleKey: "nav.weztermMonitor",
    icon: PanelsTopLeft,
    kind: "open",
    tabType: VIEW_ID,
    order: 71,
    copyUrlView: VIEW_ID,
    when: (host) => !!host.enableSsh && weztermEnabled(host),
    run: (host, shell) =>
      shell.openSingletonTab(VIEW_ID, {
        data: { hostId: Number(host.id), hostRequest: Date.now() },
      }),
  });

  app.registerHostEditorSection({
    id: "wezterm-monitor",
    group: "ssh",
    titleKey: "nav.weztermMonitor",
    icon: PanelsTopLeft,
    order: 46,
    defaults: true,
    component: HostWeztermMonitorSection,
  });

  // The row of pane buttons above an SSH terminal. Registered before the
  // companion so a host with the plugin on shows them whether or not the
  // panel has ever been opened.
  registerTerminalToolbar(app);

  // Cores before 26.10.3 have no panels beside tabs.
  if (typeof app.registerCompanion === "function") {
    app.registerCompanion("wezterm", WeztermPanel, {
      icon: PanelsTopLeft,
      titleKey: "nav.weztermMonitor",
      order: 71,
      tabTypes: ["terminal"],
      when: (_tab, host) => !!host?.enableSsh && weztermEnabled(host),
      // Without this the edge button never appears, leaving the tab menu as
      // the only way in.
      useDefaults: useWeztermCompanionDefaults,
    });
    app.registerAction("wezterm-monitor.togglePanel", ((
      _handle: unknown,
      tab: unknown,
    ) => app.toggleCompanion(tab as never, "wezterm")) as never);
    app.registerSlotContribution("tab.menu", {
      actionId: "wezterm-monitor.togglePanel",
      titleKey: "companion.toggle",
      icon: PanelsTopLeft,
      kind: "button",
      order: 11,
      when: (context) => {
        const tab = context.tab as {
          type?: string;
          host?: unknown;
          hostConfig?: unknown;
        } | null;
        return (
          tab?.type === "terminal" &&
          weztermEnabled((tab.host ?? tab.hostConfig) as never)
        );
      },
    });
  }

}
