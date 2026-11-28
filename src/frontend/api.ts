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
  paneId: number;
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
  paneId: number,
  lines = 200,
): Promise<string> {
  const { data } = await api().get<{ text: string }>(
    `/${hostId}/panes/${paneId}/text`,
    { params: { lines } },
  );
  return data.text;
}

export async function fetchSummary(): Promise<HostSummaryRow[]> {
  const { data } = await api().get<{ hosts: HostSummaryRow[] }>("/summary");
  return data.hosts;
}

export async function splitPane(
  hostId: number,
  paneId: number,
  direction: "right" | "bottom",
): Promise<number> {
  const { data } = await api().post<{ paneId: number }>(`/${hostId}/split`, {
    paneId,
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

export async function killPane(hostId: number, paneId: number): Promise<void> {
  await api().post(`/${hostId}/panes/${paneId}/kill`, { paneId });
}

export async function focusPane(hostId: number, paneId: number): Promise<void> {
  await api().post(`/${hostId}/panes/${paneId}/focus`, { paneId });
}

export async function labelPane(
  hostId: number,
  paneId: number,
  label: string,
): Promise<void> {
  await api().post(`/${hostId}/panes/${paneId}/label`, { paneId, label });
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
  paneId: number,
  text: string,
  submit: boolean,
): Promise<void> {
  await api().post(`/${hostId}/panes/${paneId}/send`, { paneId, text, submit });
}

export async function zoomPane(hostId: number, paneId: number): Promise<void> {
  await api().post(`/${hostId}/panes/${paneId}/zoom`, { paneId });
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
