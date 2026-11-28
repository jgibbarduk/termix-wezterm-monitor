import { useState } from "react";
import {
  ChevronRight,
  Focus,
  Maximize2,
  Plus,
  Scissors,
  SplitSquareHorizontal,
  SplitSquareVertical,
  SquareTerminal,
} from "lucide-react";
import { useToast, useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import {
  focusPane,
  killPane,
  labelPane,
  paneName,
  renameTab,
  spawnPane,
  splitPane,
  zoomPane,
  type WeztermPane,
  type WeztermWindow,
} from "./api.js";

/**
 * Window → tab → pane, the same shape the reference tmux plugin uses, because
 * that is the shape both multiplexers actually have. WezTerm adds one level
 * tmux lacks: a window holds tabs, a tab holds panes.
 *
 * Renaming is an inline input, not window.prompt: a plugin frontend runs in a
 * sandboxed frame, where prompt() returns null without showing anything.
 */
export function SessionTree({
  hostId,
  windows,
  selectedPaneId,
  onSelect,
  onChanged,
}: {
  hostId: number;
  windows: WeztermWindow[];
  selectedPaneId: string | null;
  onSelect: (pane: WeztermPane | null) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  function toggle(key: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function act(work: () => Promise<unknown>, success?: string) {
    try {
      await work();
      if (success) toast.success(success);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  function begin(key: string, value: string) {
    setEditing(key);
    setDraft(value);
  }

  async function commit(key: string, save: (value: string) => Promise<unknown>) {
    const value = draft.trim();
    setEditing(null);
    setDraft("");
    await act(() => save(value));
  }

  function editor(key: string, save: (value: string) => Promise<unknown>) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit(key, save)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void commit(key, save);
          if (event.key === "Escape") {
            setEditing(null);
            setDraft("");
          }
        }}
        className="min-w-0 flex-1 rounded border border-accent bg-transparent px-1 py-0.5 text-[11px] outline-none"
      />
    );
  }

  if (windows.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">{t("tab.noPanes")}</p>;
  }

  return (
    <div className="flex flex-col gap-1 p-2">
      {windows.map((window) => {
        const windowKey = `w${window.windowId}`;
        const windowClosed = collapsed.has(windowKey);
        return (
          <div key={windowKey} className="rounded-md border border-border">
            <div className="flex items-center gap-1 px-2 py-1.5">
              <button
                type="button"
                onClick={() => toggle(windowKey)}
                aria-expanded={!windowClosed}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                <ChevronRight
                  className={`size-3.5 shrink-0 transition-transform ${windowClosed ? "" : "rotate-90"}`}
                />
                <span className="truncate text-xs font-medium">
                  {window.title || t("status.window", { id: window.windowId })}
                </span>
              </button>
              <IconButton
                title={t("actions.newTab")}
                onClick={() => act(() => spawnPane(hostId, { windowId: window.windowId }))}
              >
                <Plus className="size-3.5" />
              </IconButton>
            </div>

            {!windowClosed &&
              window.tabs.map((tab) => {
                const tabKey = `t${tab.tabId}`;
                const tabClosed = collapsed.has(tabKey);
                const tabEditing = editing === tabKey;
                return (
                  <div key={tabKey} className="border-t border-border/60">
                    <div className="group flex items-center">
                      <button
                        type="button"
                        onClick={() => toggle(tabKey)}
                        aria-expanded={!tabClosed}
                        className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1 text-left"
                      >
                        <ChevronRight
                          className={`size-3 shrink-0 text-muted-foreground transition-transform ${tabClosed ? "" : "rotate-90"}`}
                        />
                        {!tabEditing && (
                          <span className="truncate text-[11px] text-muted-foreground">
                            {tab.title || t("status.tab", { id: tab.tabId })}
                          </span>
                        )}
                      </button>
                      {tabEditing ? (
                        <div className="flex min-w-0 flex-1 pr-2">
                          {editor(tabKey, (value) => renameTab(hostId, tab.tabId, value))}
                        </div>
                      ) : (
                        <button
                          type="button"
                          title={t("actions.rename")}
                          aria-label={t("actions.rename")}
                          onClick={() => begin(tabKey, tab.title)}
                          className="mr-2 rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <PencilIcon />
                        </button>
                      )}
                    </div>

                    {!tabClosed &&
                      tab.panes.map((pane) => {
                        const selected = pane.paneRef === selectedPaneId;
                        const paneKey = `p${pane.paneRef}`;
                        const paneEditing = editing === paneKey;
                        return (
                          <div
                            key={paneKey}
                            className={`group flex items-center gap-1.5 px-4 py-1 ${
                              selected ? "bg-accent/40" : "hover:bg-accent/20"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onSelect(pane)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              <SquareTerminal className="size-3 shrink-0 text-muted-foreground" />
                              {!paneEditing && (
                                <span className="truncate text-[11px]">{paneName(pane)}</span>
                              )}
                              {pane.isZoomed && (
                                <span className="shrink-0 rounded bg-muted px-1 text-[9px] text-muted-foreground">
                                  {t("status.zoom")}
                                </span>
                              )}
                            </button>

                            {paneEditing ? (
                              <div className="flex min-w-0 flex-1">
                                {editor(paneKey, (value) =>
                                  labelPane(hostId, pane.paneRef, value),
                                )}
                              </div>
                            ) : (
                              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                <IconButton
                                  title={t("actions.label")}
                                  onClick={() => begin(paneKey, pane.label ?? "")}
                                >
                                  <TagIcon />
                                </IconButton>
                                <IconButton
                                  title={t("actions.focus")}
                                  onClick={() => act(() => focusPane(hostId, pane.paneRef))}
                                >
                                  <Focus className="size-3" />
                                </IconButton>
                                <IconButton
                                  title={t("actions.splitRight")}
                                  onClick={() =>
                                    act(() => splitPane(hostId, pane.paneRef, "right"))
                                  }
                                >
                                  <SplitSquareHorizontal className="size-3" />
                                </IconButton>
                                <IconButton
                                  title={t("actions.splitDown")}
                                  onClick={() =>
                                    act(() => splitPane(hostId, pane.paneRef, "bottom"))
                                  }
                                >
                                  <SplitSquareVertical className="size-3" />
                                </IconButton>
                                <IconButton
                                  title={t("actions.zoom")}
                                  onClick={() => act(() => zoomPane(hostId, pane.paneRef))}
                                >
                                  <Maximize2 className="size-3" />
                                </IconButton>
                                <IconButton
                                  title={t("actions.kill")}
                                  onClick={() => act(() => killPane(hostId, pane.paneRef))}
                                >
                                  <Scissors className="size-3" />
                                </IconButton>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
          </div>
        );
      })}
    </div>
  );
}

function PencilIcon() {
  return <span className="text-[10px]">✎</span>;
}

function TagIcon() {
  return <span className="text-[10px]">⚑</span>;
}

function IconButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      {children}
    </button>
  );
}
