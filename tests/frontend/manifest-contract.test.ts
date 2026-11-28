// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import manifestJson from "../../manifest.json" with { type: "json" };
import * as plugin from "../../src/frontend/index.js";

/**
 * Termix refuses the whole plugin when a frontend registers something the
 * manifest does not declare:
 *
 *   wezterm-monitor: dashboard card "wezterm-hosts" is not declared in
 *   manifest contributes.dashboardCards
 *
 * `termix-plugin validate` cannot see this — it reads the manifest and the build
 * output, never `activate(app)` — so the contract is checked here instead.
 *
 * This walks a fake `app` that records every registration and compares the ids
 * against the manifest.
 */

interface Registration {
  kind: string;
  id: string;
}

function fakeApp(registrations: Registration[]) {
  const record = (kind: string) => (id: string, ...rest: unknown[]) => {
    registrations.push({ kind, id });
    // registerTab(type, component, options) has the id first too.
    void rest;
    return () => {};
  };

  return {
    api: { get: vi.fn(), post: vi.fn() },
    frame: { role: "view" as const },
    onDispose: vi.fn(),
    registerTab: record("tab"),
    registerDashboardCard: (card: { id: string }) => {
      registrations.push({ kind: "card", id: card.id });
      return () => {};
    },
    registerHostAction: (action: { id: string }) => {
      registrations.push({ kind: "hostAction", id: action.id });
      return () => {};
    },
    registerHostEditorSection: (section: { id: string }) => {
      registrations.push({ kind: "hostEditorSection", id: section.id });
      return () => {};
    },
    registerCompanion: (id: string) => {
      registrations.push({ kind: "companion", id });
      return () => {};
    },
    registerAction: record("action"),
    registerSlotContribution: record("slotContribution"),
    registerPaletteEntry: record("paletteEntry"),
    registerKeybindingAction: record("keybindingAction"),
    toggleCompanion: vi.fn(),
  };
}

describe("manifest declares what the frontend registers", () => {
  it("declares every tab, card and panel the frontend registers", () => {
    const registrations: Registration[] = [];
    // The cast is deliberate: this is a hand-built stand-in for a large
    // interface, and the assertions below are about ids, not shapes.
    plugin.activate(fakeApp(registrations) as never);

    const manifest = manifestJson as {
      contributes: {
        tabs?: { id: string }[];
        panels?: { id: string }[];
        dashboardCards?: { id: string }[];
      };
    };

    const declared = {
      tab: new Set((manifest.contributes.tabs ?? []).map((entry) => entry.id)),
      card: new Set((manifest.contributes.dashboardCards ?? []).map((entry) => entry.id)),
    };

    const tabs = registrations.filter((entry) => entry.kind === "tab");
    const cards = registrations.filter((entry) => entry.kind === "card");

    expect(tabs.length).toBeGreaterThan(0);
    expect(cards.length).toBeGreaterThan(0);

    for (const tab of tabs) {
      expect(declared.tab.has(tab.id), `tab "${tab.id}" not in contributes.tabs`).toBe(true);
    }
    for (const card of cards) {
      expect(
        declared.card.has(card.id),
        `card "${card.id}" not in contributes.dashboardCards`,
      ).toBe(true);
    }
  });

  it("declares the enable switch the host editor section writes", () => {
    const manifest = manifestJson as {
      contributes: {
        hostCapability?: { key?: string };
        settings?: { host?: { enableKey?: string } };
      };
    };
    const capabilityKey = manifest.contributes.hostCapability?.key;
    const settingsKey = manifest.contributes.settings?.host?.enableKey;
    expect(capabilityKey).toBeTruthy();
    // If these drift, the switch the UI writes is not the one core reads.
    if (settingsKey) expect(settingsKey).toBe(capabilityKey);
  });
});
