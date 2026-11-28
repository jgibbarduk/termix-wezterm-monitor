import { describe, expect, it } from "vitest";
import { ansi256, parseAnsi } from "../../src/frontend/ansi.js";

/**
 * `cli get-text --format vt` output is rendered as React text and spans, never
 * as markup. These pin the parser to what the CLI actually prints: SGR colour,
 * a reset, and a newline per row, with everything else dropped.
 */

const ESC = "\u001b";
const RED = `${ESC}[38;2;255;71;87m`;
const RESET = `${ESC}[39m`;

describe("parseAnsi", () => {
  it("splits one line into styled runs and plain text", () => {
    const lines = parseAnsi(`${RED}red${RESET} plain`);
    expect(lines).toHaveLength(1);
    expect(lines[0].map((run) => run.text)).toEqual(["red", " plain"]);
    expect(lines[0][0].style.color).toBe("rgb(255,71,87)");
    expect(lines[0][1].style.color).toBeUndefined();
  });

  it("keeps a newline as a line break and drops a trailing one", () => {
    expect(parseAnsi("a\nb\n")).toHaveLength(2);
    expect(parseAnsi("a\nb")).toHaveLength(2);
    expect(parseAnsi("a\n\nb")).toHaveLength(3);
  });

  it("applies a reset to every style set before it", () => {
    const lines = parseAnsi(`${ESC}[1;4;38;5;196mbold underline${ESC}[0mplain`);
    expect(lines[0][0].style).toMatchObject({ bold: true, underline: true });
    expect(lines[0][1].style).toEqual({});
  });

  it("reads 256-colour and 8-bit SGR codes", () => {
    expect(parseAnsi(`${ESC}[38;5;46mx`)[0][0].style.color).toBe("rgb(0,255,0)");
    expect(parseAnsi(`${ESC}[44mx`)[0][0].style.background).toBe("rgb(0,0,238)");
    expect(parseAnsi(`${ESC}[1;31mx`)[0][0].style).toMatchObject({ bold: true });
  });

  it("drops cursor movement and other sequences rather than drawing them", () => {
    const lines = parseAnsi(`${ESC}[2K${ESC}[H${ESC}[1;1Hvisible${ESC}[?25l`);
    expect(lines).toHaveLength(1);
    expect(lines[0].map((run) => run.text).join("")).toBe("visible");
  });

  it("drops an OSC title sequence whole", () => {
    const lines = parseAnsi(`${ESC}]0;a title\u0007text`);
    expect(lines[0].map((run) => run.text).join("")).toBe("text");
  });

  it("keeps text that looks like markup as text", () => {
    const lines = parseAnsi("<script>alert(1)</script> & stuff");
    expect(lines[0][0].text).toBe("<script>alert(1)</script> & stuff");
  });

  it("handles an unterminated escape at the end without hanging", () => {
    expect(parseAnsi(`done${ESC}[38;2;1`)).toHaveLength(1);
  });
});

describe("ansi256", () => {
  it("maps the cube and the greys", () => {
    expect(ansi256(16)).toBe("rgb(0,0,0)");
    expect(ansi256(231)).toBe("rgb(255,255,255)");
    expect(ansi256(232)).toBe("rgb(8,8,8)");
  });

  it("refuses an index outside the table", () => {
    expect(ansi256(256)).toBeUndefined();
    expect(ansi256(-1)).toBeUndefined();
  });
});
