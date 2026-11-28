import { describe, expect, it } from "vitest";
import { signalFor } from "../../src/backend/events.js";

/**
 * `cli events --format json` is promised append-only: ThinkTerm adds event types
 * and fields, and never removes or retypes them. So the parser is pinned to
 * behaviour that must survive that promise — a new type is ignored, a shape
 * change wakes the view, a notice carries its text, and garbage never throws.
 */

describe("signalFor", () => {
  it("wakes the view for a change to the tree", () => {
    const signal = signalFor('{"type":"pane_added","pane_id":7}');
    expect(signal).toMatchObject({ kind: "shape", event: "pane_added", paneRef: "7" });
  });

  it("keeps a remote pane id in the form the CLI prints", () => {
    expect(signalFor('{"type":"pane_removed","pane_id":"box1/18"}')).toMatchObject({
      paneRef: "box1/18",
    });
  });

  it("treats a label or tab title change as a shape change", () => {
    expect(signalFor('{"type":"pane_label_changed","pane_id":3}')?.kind).toBe("shape");
    expect(signalFor('{"type":"tab_title_changed","tab_id":1}')?.kind).toBe("shape");
  });

  it("carries the text of a notice, which cli list cannot express", () => {
    expect(
      signalFor('{"type":"notification","title":"Build","body":"done","pane_id":2}'),
    ).toMatchObject({ kind: "notice", event: "notification", text: "done", paneRef: "2" });
    expect(signalFor('{"type":"bell","pane_id":4}')?.kind).toBe("notice");
    expect(signalFor('{"type":"program_exited","exit_code":1,"pane_id":5}')?.kind).toBe(
      "notice",
    );
  });

  it("routes a title change separately, so a spinner can be coalesced", () => {
    expect(signalFor('{"type":"title_changed","pane_id":5,"title":"x"}')?.kind).toBe("title");
    expect(signalFor('{"type":"window_title_changed","window_id":2}')?.kind).toBe("title");
  });

  it("ignores an event type it does not know, rather than failing", () => {
    // The CLI promises to add types. A plugin that threw would break on upgrade.
    expect(signalFor('{"type":"something_new","detail":1}')).toBeNull();
    expect(signalFor('{"type":"agent_status","agent":"claude","state":"working"}')).toBeNull();
    const shape = signalFor('{"type":"tab_added","tab_id":3}');
    expect(shape).not.toBeNull();
  });

  it("survives input that is not an event at all", () => {
    expect(signalFor("not json")).toBeNull();
    expect(signalFor("[]")).toBeNull();
    expect(signalFor("null")).toBeNull();
    expect(signalFor('{"no_type":true}')).toBeNull();
    expect(signalFor('{"type":""}')).toBeNull();
    expect(signalFor('{"type":42}')).toBeNull();
  });

  it("truncates a long notice so one event cannot bloat a view", () => {
    const body = "x".repeat(1000);
    const signal = signalFor(JSON.stringify({ type: "notification", body }));
    expect(signal?.text?.length).toBe(300);
  });
});
