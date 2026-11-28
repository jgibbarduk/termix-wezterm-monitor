import { useSettings, useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import type { CompanionDefaults } from "@termix-ssh/plugin-sdk/frontend";
import { WeztermMonitor } from "./WeztermMonitor.js";

/**
 * Starting state of the panel, from the user's settings.
 *
 * `edgeButton` is what draws the grab handle on the terminal's edge. Without
 * this hook the panel can still be opened from the tab menu, but there is
 * nothing on screen to click.
 */
export function useWeztermCompanionDefaults(): CompanionDefaults {
  const { values } = useSettings("user");
  const side = values.companionSide;
  return {
    open: values.companionAutoOpen === true,
    side: side === "left" || side === "bottom" ? side : "right",
    size: typeof values.companionSize === "number" ? values.companionSize : 300,
    edgeButton: values.companionEdgeButton !== false,
  };
}

/**
 * The panel drawn beside an SSH terminal.
 *
 * Termix hands a companion its tab, whose host is the machine the terminal
 * is connected to — which is the machine whose mux we want. A host without a
 * running mux renders the "no server" message rather than failing.
 */
export function WeztermPanel({
  tab,
  isVisible,
}: {
  tab?: { host?: { id?: number | string } | null } | null;
  isVisible?: boolean;
}) {
  const { t } = useTranslation();
  const hostId = tab?.host?.id !== undefined ? Number(tab.host.id) : null;

  if (hostId === null) {
    return <p className="p-3 text-xs text-muted-foreground">{t("tab.pickHost")}</p>;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-2 py-1">
        <span className="flex-1 truncate text-[11px] text-muted-foreground">
          {t("nav.weztermMonitor")}
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <WeztermMonitor hostId={hostId} isVisible={isVisible !== false} compact />
      </div>
    </div>
  );
}
