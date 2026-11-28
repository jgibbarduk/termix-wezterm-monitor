import type { PluginApiClient } from "@termix-ssh/plugin-sdk/frontend";

let client: PluginApiClient | null = null;

/** Set from activate with app.api, cleared on deactivate. */
export function setWeztermApi(api: PluginApiClient | null): void {
  client = api;
}

function api(): PluginApiClient {
  if (!client) throw new Error("The WezTerm Monitor plugin is not active");
  return client;
}

export interface PaneSize {
  rows: number;
  cols: number;
}

export interface WeztermPane {
  windowId: number;
  tabId: number;
  /** Numeric id for a local pane; -1 when it lives on another machine. */
  paneId: number;
  /** The id as the CLI printed it: "18" or "MACHINE/18". */
  paneRef: string;
  /** True when the pane is on another server and needs `--pane`. */
  isRemote: boolean;
  label: string | null;
  machine: string | null;
  workspace: string;
  title: string;
  cwd: string;
  size: PaneSize;
  tabTitle: string;
  windowTitle: string;
  isActive: boolean;
  isZoomed: boolean;
  space?: string;
  project?: string;
  thread?: string;
}

export interface WeztermTab {
  tabId: number;
  title: string;
  panes: WeztermPane[];
}

export interface WeztermWindow {
  windowId: number;
  title: string;
  tabs: WeztermTab[];
}

export interface Environment {
  binary: string;
  socket: string;
  flavour: "wezterm" | "thinkterm";
  version: string;
}

export interface Overview {
  environment: Environment;
  windows: WeztermWindow[];
  totalPanes: number;
}

export interface HostSummaryRow {
  hostId: number;
  name: string;
  available: boolean;
  panes: number;
  error?: string;
}

export async function fetchOverview(hostId: number): Promise<Overview> {
  const { data } = await api().get<Overview>(`/${hostId}/overview`);
  return data;
}

export async function fetchPaneText(
  hostId: number,
  paneRef: string,
  lines = 200,
  format: "text" | "vt" = "text",
): Promise<string> {
  const { data } = await api().get<{ text: string }>(
    `/${hostId}/panes/${encodeURIComponent(paneRef)}/text`,
    { params: { lines, format } },
  );
  return data.text;
}

export async function fetchSummary(): Promise<HostSummaryRow[]> {
  const { data } = await api().get<{ hosts: HostSummaryRow[] }>("/summary");
  return data.hosts;
}

export async function splitPane(
  hostId: number,
  paneRef: string,
  direction: "right" | "bottom",
): Promise<number> {
  const { data } = await api().post<{ paneId: number }>(`/${hostId}/split`, {
    paneId: paneRef,
    direction,
  });
  return data.paneId;
}

export async function spawnPane(
  hostId: number,
  options: { cwd?: string; windowId?: number; newWindow?: boolean } = {},
): Promise<number> {
  const { data } = await api().post<{ paneId: number }>(`/${hostId}/spawn`, options);
  return data.paneId;
}

export async function killPane(hostId: number, paneRef: string): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/kill`, { paneId: paneRef });
}

export async function focusPane(hostId: number, paneRef: string): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/focus`, { paneId: paneRef });
}

export async function labelPane(
  hostId: number,
  paneRef: string,
  label: string,
): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/label`, {
    paneId: paneRef,
    label,
  });
}

export async function renameTab(
  hostId: number,
  tabId: number,
  title: string,
): Promise<void> {
  await api().post(`/${hostId}/tabs/${tabId}/title`, { title });
}

export async function sendText(
  hostId: number,
  paneRef: string,
  text: string,
  submit: boolean,
): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/send`, {
    paneId: paneRef,
    text,
    submit,
  });
}

export async function zoomPane(hostId: number, paneRef: string): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/zoom`, { paneId: paneRef });
}

/** Human-readable pane name: label, then title, then bare id. */
export function paneName(pane: WeztermPane): string {
  return pane.label || pane.title || `pane ${pane.paneId}`;
}

/** Strip the `file://host` scheme WezTerm reports cwd with. */
export function cwdPath(cwd: string): string {
  if (!cwd) return "";
  try {
    return decodeURIComponent(cwd.replace(/^file:\/\//, "").replace(/^\/\//, "/"));
  } catch {
    return cwd;
  }
}

/** The pane the mux has focused, or null when no pane is focused there. */
export async function fetchActivePane(hostId: number): Promise<WeztermPane | null> {
  const { data } = await api().get<{ pane: WeztermPane | null }>(`/${hostId}/active-pane`);
  return data.pane;
}

/** Move the mux's focus to an adjacent pane. */
export async function activatePane(
  hostId: number,
  paneRef: string,
  direction: "Next" | "Prev" | "Up" | "Down" | "Left" | "Right" = "Next",
): Promise<void> {
  await api().post(`/${hostId}/panes/${encodeURIComponent(paneRef)}/activate`, {
    direction,
  });
}
