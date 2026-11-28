import { describe, expect, it } from "vitest";
import {
  buildDetectionScriptForTest,
  groupPanes,
  isPaneId,
  isPaneRef,
  parseDetection,
  parsePanes,
} from "../../src/backend/wezterm.js";

/**
 * These cover the two places where guessing is expensive: the detection
 * probe's key=value contract with the shell script, and the pane parser's
 * tolerance of two different WezTerm flavours.
 */

describe("parseDetection", () => {
  const full = [
    "found=1",
    "binary=/home/tester/.local/bin/wezterm",
    "version=thinkterm 0.6.2",
    "flavour=thinkterm",
    "socket=/home/tester/.local/share/thinkterm/sock",
  ].join("\n");

  it("reads a complete ThinkTerm detection", () => {
    expect(parseDetection(full)).toEqual({
      binary: "/home/tester/.local/bin/wezterm",
      socket: "/home/tester/.local/share/thinkterm/sock",
      flavour: "thinkterm",
      version: "thinkterm 0.6.2",
    });
  });

  it("treats an unknown version prefix as stock wezterm", () => {
    // The probe writes flavour= from the version string, so change both.
    const out = full
      .replace("version=thinkterm 0.6.2", "version=wezterm 20240203-110809-5046fc22")
      .replace("flavour=thinkterm", "flavour=wezterm");
    expect(parseDetection(out)?.flavour).toBe("wezterm");
  });

  it("falls back to wezterm when the flavour line is missing", () => {
    const out = full.replace("flavour=thinkterm\n", "");
    expect(parseDetection(out)?.flavour).toBe("wezterm");
  });

  it("returns null when no binary was found", () => {
    expect(parseDetection("found=0")).toBeNull();
  });

  it("returns null when a binary was found but no socket answered", () => {
    // This is the headless-host case: binary installed, no live mux.
    const out = "found=1\nbinary=/usr/local/bin/wezterm\nversion=wezterm 1\nflavour=wezterm\nsocket=";
    expect(parseDetection(out)).toBeNull();
  });

  it("ignores noise lines that are not key=value", () => {
    const out = `warning: something\n${full}\n`;
    expect(parseDetection(out)?.socket).toBe("/home/tester/.local/share/thinkterm/sock");
  });

  it("keeps an equals sign that appears in the value", () => {
    const out = full.replace("/sock", "/sock=2");
    expect(parseDetection(out)?.socket).toBe("/home/tester/.local/share/thinkterm/sock=2");
  });
});

describe("isPaneId", () => {
  it("accepts 0, because WezTerm numbers panes from 0", () => {
    expect(isPaneId(0)).toBe(true);
  });

  it("accepts a numeric string", () => {
    expect(isPaneId("18")).toBe(true);
  });

  it("rejects an empty value, which Number() would turn into 0", () => {
    expect(isPaneId("")).toBe(false);
    expect(isPaneId(null)).toBe(false);
    expect(isPaneId(undefined)).toBe(false);
  });

  it("rejects negatives, fractions and text", () => {
    expect(isPaneId(-1)).toBe(false);
    expect(isPaneId(1.5)).toBe(false);
    expect(isPaneId("abc")).toBe(false);
    expect(isPaneId("1; rm -rf /")).toBe(false);
  });
});

describe("parsePanes", () => {
  const thinktermRow = {
    window_id: 0,
    tab_id: 3,
    pane_id: 0,
    label: null,
    machine: null,
    workspace: "default",
    size: { rows: 40, cols: 120, pixel_width: 120, pixel_height: 40 },
    title: "zsh",
    cwd: "file:///home/tester",
    cursor_x: 0,
    cursor_y: 0,
    tab_title: "",
    window_title: "win",
    is_active: false,
    is_zoomed: false,
    space: "sp",
    space_id: "space-1",
    project: "proj",
    project_id: "project-1",
    thread: "main",
    thread_id: "thread-1",
  };

  it("reads the fields both flavours share", () => {
    const [pane] = parsePanes(JSON.stringify([thinktermRow]));
    expect(pane.windowId).toBe(0);
    expect(pane.tabId).toBe(3);
    expect(pane.paneId).toBe(0);
    expect(pane.size).toEqual({ rows: 40, cols: 120 });
    expect(pane.cwd).toBe("file:///home/tester");
  });

  it("reads ThinkTerm's extra fields when present", () => {
    const [pane] = parsePanes(JSON.stringify([thinktermRow]));
    expect(pane.space).toBe("sp");
    expect(pane.project).toBe("proj");
    expect(pane.threadId).toBe("thread-1");
  });

  it("leaves the extra fields undefined on stock WezTerm", () => {
    const { space, space_id, project, project_id, thread, thread_id, ...stock } =
      thinktermRow;
    const [pane] = parsePanes(JSON.stringify([stock]));
    expect(pane.project).toBeUndefined();
    expect(pane.threadId).toBeUndefined();
  });

  it("sorts panes by id and skips rows without one", () => {
    const rows = [
      { ...thinktermRow, pane_id: 9 },
      { ...thinktermRow, pane_id: 2 },
      { ...thinktermRow, pane_id: "nope" },
    ];
    expect(parsePanes(JSON.stringify(rows)).map((p) => p.paneId)).toEqual([2, 9]);
  });

  it("survives an empty or malformed body", () => {
    expect(parsePanes("")).toEqual([]);
    expect(parsePanes("not json")).toEqual([]);
    expect(parsePanes('{"a":1}')).toEqual([]);
  });
});

describe("groupPanes", () => {
  const pane = (windowId: number, tabId: number, paneId: number) =>
    ({
      windowId,
      tabId,
      paneId,
      label: null,
      machine: null,
      workspace: "",
      title: "",
      cwd: "",
      size: { rows: 1, cols: 1 },
      tabTitle: "",
      windowTitle: `w${windowId}`,
      isActive: false,
      isZoomed: false,
    }) as const;

  it("nests panes under their tab and tabs under their window", () => {
    const tree = groupPanes([
      pane(0, 0, 0),
      pane(0, 0, 1),
      pane(0, 5, 2),
      pane(1, 6, 3),
    ] as never);

    expect(tree).toHaveLength(2);
    expect(tree[0].windowId).toBe(0);
    expect(tree[0].tabs.map((t) => t.tabId)).toEqual([0, 5]);
    expect(tree[0].tabs[0].panes).toHaveLength(2);
    expect(tree[1].tabs[0].panes[0].paneId).toBe(3);
  });

  it("keeps a pane whose window id never groups it anywhere else", () => {
    expect(groupPanes([pane(4, 4, 4)] as never)).toHaveLength(1);
  });
});

describe("detection script", () => {
  it("finds a binary that only exists under $HOME", () => {
    // WZM-006: a literal "~/.local/bin/wezterm" candidate never matched,
    // because the case statement tests for a leading "/" and command -v does
    // not expand a tilde. The candidate must be a shell word, not quoted.
    const found = buildDetectionScriptForTest();
    expect(found).toContain("$HOME/.local/bin/wezterm");
    expect(found).not.toContain("'$HOME/.local/bin/wezterm'");
    expect(found).not.toContain("~/.local/bin");
  });
});

describe("detection script: socket and binary sources", () => {
  it("captures an inherited socket before unsetting it", () => {
    // The probe used to unset WEZTERM_UNIX_SOCKET and then list
    // "$WEZTERM_UNIX_SOCKET" as a candidate, which always expanded to "".
    const script = buildDetectionScriptForTest();
    const capture = script.indexOf('WS="$WEZTERM_UNIX_SOCKET"');
    const unset = script.indexOf("unset WEZTERM_UNIX_SOCKET");
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(capture).toBeLessThan(unset);
    expect(script).toContain('for s in "$WS" ');
  });

  it("keeps candidates as unquoted shell words so $HOME expands", () => {
    const script = buildDetectionScriptForTest();
    expect(script).toContain("$HOME/.local/share/wezterm/sock");
    expect(script).not.toContain('"$HOME/.local/share/wezterm/sock"');
  });
});

describe("remote panes", () => {
  it("keeps a pane whose id is MACHINE/ID instead of dropping it", () => {
    // `pane_id` is a number for a local pane and "MACHINE/ID" for one on
    // another server. Number("box1/18") is NaN, which used to discard the row.
    const [pane] = parsePanes(
      JSON.stringify([
        {
          window_id: 0,
          tab_id: 1,
          pane_id: "box1/18",
          workspace: "w",
          title: "t",
          cwd: "",
          size: { rows: 1, cols: 1 },
          is_active: false,
          is_zoomed: false,
        },
      ]),
    );
    expect(pane.isRemote).toBe(true);
    expect(pane.paneRef).toBe("box1/18");
    expect(pane.paneId).toBe(-1);
  });

  it("reads a numeric pane id as a local reference", () => {
    const [pane] = parsePanes(
      JSON.stringify([
        {
          window_id: 0,
          tab_id: 1,
          pane_id: 18,
          workspace: "w",
          title: "t",
          cwd: "",
          size: { rows: 1, cols: 1 },
          is_active: true,
          is_zoomed: false,
        },
      ]),
    );
    expect(pane.isRemote).toBe(false);
    expect(pane.paneRef).toBe("18");
    expect(pane.paneId).toBe(18);
  });
});

describe("isPaneRef", () => {
  it("accepts a local id and a MACHINE/ID reference", () => {
    expect(isPaneRef("18")).toBe(true);
    expect(isPaneRef("box1/18")).toBe(true);
  });

  it("rejects anything that could reach the shell", () => {
    expect(isPaneRef("1; rm -rf /")).toBe(false);
    expect(isPaneRef("a/b/c")).toBe(false);
    expect(isPaneRef("")).toBe(false);
    expect(isPaneRef("-1")).toBe(false);
  });
});
