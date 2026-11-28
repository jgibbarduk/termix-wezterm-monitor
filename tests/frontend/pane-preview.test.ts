// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizePaneHtml } from "../../src/frontend/PanePreview.js";

/**
 * `get-text --format html` output is rendered with dangerouslySetInnerHTML, so
 * this is the one place a pane's content could become markup. A pane runs
 * whatever the remote program printed, which makes it untrusted.
 */

const REAL = '<pre style="color:#ffffff;background-color:#1e1e1e"> <span style="color:#00b4ff;font-weight:bold">TODO</span> 6/6</pre>';

describe("sanitizePaneHtml", () => {
  it("keeps the shape get-text actually emits", () => {
    const out = sanitizePaneHtml(REAL);
    expect(out).toContain("TODO");
    expect(out).toContain("color:#00b4ff");
  });

  it("rejects markup that is not a <pre>", () => {
    expect(sanitizePaneHtml("<div>hi</div>")).toBeNull();
    expect(sanitizePaneHtml("plain text")).toBeNull();
  });

  it("rejects any tag other than span", () => {
    expect(sanitizePaneHtml('<pre><img src=x onerror="alert(1)"></pre>')).toBeNull();
    expect(sanitizePaneHtml("<pre><script>alert(1)</script></pre>")).toBeNull();
    expect(sanitizePaneHtml('<pre><a href="javascript:1">x</a></pre>')).toBeNull();
  });

  it("rejects an attribute other than style", () => {
    expect(sanitizePaneHtml('<pre><span onclick="alert(1)">x</span></pre>')).toBeNull();
    expect(sanitizePaneHtml('<pre><span class="x">x</span></pre>')).toBeNull();
  });

  it("rejects a style property outside the allowed set", () => {
    expect(
      sanitizePaneHtml('<pre><span style="position:fixed;inset:0">x</span></pre>'),
    ).toBeNull();
    expect(sanitizePaneHtml('<pre><span style="behavior:url(x)">x</span></pre>')).toBeNull();
  });

  it("rejects a url() or expression() anywhere in a style value", () => {
    expect(
      sanitizePaneHtml('<pre><span style="background-color:url(http://x/y)">x</span></pre>'),
    ).toBeNull();
    expect(
      sanitizePaneHtml('<pre><span style="color:expression(alert(1))">x</span></pre>'),
    ).toBeNull();
  });

  it("rejects an attempt to close the pre early", () => {
    expect(sanitizePaneHtml("<pre>x</pre><script>alert(1)</script>")).toBeNull();
  });

  it("returns null for empty input so the caller falls back to text", () => {
    expect(sanitizePaneHtml("")).toBeNull();
  });
});
