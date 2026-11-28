/**
 * The button row the SSH terminal shows above a session, in the shape a tmux
 * bar has: move between panes, split, zoom, close, and open the full monitor.
 *
 * A terminal tab is not a pane, so there is no `$WEZTERM_PANE` here. Each
 * button asks the backend which pane the mux has focused (`/active-pane`) and
 * acts on that one, which is what a tmux bar does too.
 *
 * The buttons are slot contributions, not a component: Termix draws them from
 * the manifest and re-derives the list on every render, so nothing here keeps
 * React state that a re-render could lose. The terminal's own toolbar is
 * desktop-only in current Termix, so the companion panel carries the same
 * actions for phones.
 */
import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { useToast, useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Maximize2,
  PanelsTopLeft,
  Plus,
  Rows2,
  X,
} from "lucide-react";
import {
  activatePane,
  fetchActivePane,
  killPane,
  spawnPane,
  splitPane,
  zoomPane,
} from "./api.js";

/** What the terminal hands a toolbar action. Only these fields are used. */
interface TerminalSlotApi {
  host?: { id?: number | string; enableSsh?: boolean; pluginSettings?: Record<string, unknown> };
}

const TOOLBAR_SLOT = "terminal.toolbar";

function hostIdOf(slot: TerminalSlotApi | undefined): number | null {
  const raw = slot?.host?.id;
  if (raw === undefined || raw === null) return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function enabledFor(host: TerminalSlotApi["host"]): boolean {
  if (!host?.enableSsh) return false;
  const settings = host.pluginSettings?.["wezterm-monitor"] as
    | { enableWeztermMonitor?: boolean }
    | undefined;
  return settings?.enableWeztermMonitor === true;
}

/**
 * Register the bar. Every handler resolves the focused pane first, so a button
 * never needs a selection kept anywhere else.
 */
export function registerTerminalToolbar(app: TermixApp): void {
  /**
   * A string from the plugin's locales, read when it is needed.
   *
   * `useTranslation` and `useToast` read the shell bridge, which is not
   * attached while `activate` runs — only once a frame mounts. Resolving them
   * per call keeps activation free of side effects and still translates.
   */
  function tr(key: string, fallback: string): string {
    try {
      const text = useTranslation().t(key);
      return typeof text === "string" && text !== key ? text : fallback;
    } catch {
      return fallback;
    }
  }

  /** Report a failure to the person who pressed the button. */
  function notify(message: string): void {
    try {
      useToast().error(message);
    } catch {
      // No shell bridge yet: nothing to show this on.
    }
  }

  /** Run `fn` against the focused pane, reporting a host with no mux. */
  async function withActivePane(
    slot: TerminalSlotApi | undefined,
    fn: (hostId: number, paneRef: string) => Promise<void>,
  ): Promise<void> {
    const hostId = hostIdOf(slot);
    if (hostId === null) return;
    try {
      const pane = await fetchActivePane(hostId);
      if (!pane) {
        notify(tr("toolbar.noFocusedPane", "No focused WezTerm pane on that host."));
        return;
      }
      await fn(hostId, pane.paneRef);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  }

  const buttons: Array<{
    id: string;
    titleKey: string;
    icon: typeof ChevronRight;
    order: number;
    run: (slot: TerminalSlotApi | undefined) => Promise<void> | void;
  }> = [
    {
      id: "wezterm-monitor.prevPane",
      titleKey: "toolbar.prevPane",
      icon: ChevronLeft,
      order: 20,
      run: (slot) =>
        withActivePane(slot, async (hostId, paneRef) => {
          await activatePane(hostId, paneRef, "Prev");
        }),
    },
    {
      id: "wezterm-monitor.nextPane",
      titleKey: "toolbar.nextPane",
      icon: ChevronRight,
      order: 21,
      run: (slot) =>
        withActivePane(slot, async (hostId, paneRef) => {
          await activatePane(hostId, paneRef, "Next");
        }),
    },
    {
      id: "wezterm-monitor.splitRight",
      titleKey: "actions.splitRight",
      icon: Columns2,
      order: 22,
      run: (slot) =>
        withActivePane(slot, async (hostId, paneRef) => {
          await splitPane(hostId, paneRef, "right");
        }),
    },
    {
      id: "wezterm-monitor.splitDown",
      titleKey: "actions.splitDown",
      icon: Rows2,
      order: 23,
      run: (slot) =>
        withActivePane(slot, async (hostId, paneRef) => {
          await splitPane(hostId, paneRef, "bottom");
        }),
    },
    {
      id: "wezterm-monitor.zoom",
      titleKey: "actions.zoom",
      icon: Maximize2,
      order: 24,
      run: (slot) =>
        withActivePane(slot, async (hostId, paneRef) => {
          await zoomPane(hostId, paneRef);
        }),
    },
    {
      id: "wezterm-monitor.newTab",
      titleKey: "actions.newTab",
      icon: Plus,
      order: 25,
      run: async (slot) => {
        const hostId = hostIdOf(slot);
        if (hostId === null) return;
        try {
          await spawnPane(hostId, {});
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      id: "wezterm-monitor.closePane",
      titleKey: "actions.kill",
      icon: X,
      order: 26,
      run: async (slot) => {
        // Closing a pane ends whatever runs in it. The panel asks first, and a
        // bar button is one tap away from a thumb, so it asks here too.
        const agreed = await app
          .confirm({
            title: tr("toolbar.closeConfirmTitle", "Close this pane?"),
            description: tr("toolbar.closeConfirmBody", "Whatever is running in the focused WezTerm pane ends."),
            confirmLabel: tr("toolbar.closeConfirmAction", "Close pane"),
            destructive: true,
          })
          .catch(() => false);
        if (!agreed) return;
        await withActivePane(slot, async (hostId, paneRef) => {
          await killPane(hostId, paneRef);
        });
      },
    },
    {
      id: "wezterm-monitor.openMonitor",
      titleKey: "actions.openTab",
      icon: PanelsTopLeft,
      order: 27,
      run: (slot) => {
        const hostId = hostIdOf(slot);
        if (hostId === null) return;
        app.tabs.openSingletonTab("wezterm_monitor", {
          data: { hostId, hostRequest: Date.now() },
        });
      },
    },
  ];

  for (const button of buttons) {
    app.registerAction(button.id, ((slot: TerminalSlotApi) => {
      void button.run(slot);
    }) as never);
    app.registerSlotContribution(TOOLBAR_SLOT, {
      actionId: button.id,
      titleKey: button.titleKey,
      icon: button.icon,
      kind: "button",
      order: button.order,
      when: (context) => {
        // The slot hands `{ host }`; a contribution with no host is not ours.
        if (!("host" in context)) return false;
        const host = context.host;
        return enabledFor(
          host !== null && typeof host === "object"
            ? (host as TerminalSlotApi["host"])
            : undefined,
        );
      },
    });
  }
}
