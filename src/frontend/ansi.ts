/**
 * Turns the VT stream `cli get-text --format vt` prints into lines of styled
 * runs, so the preview can render a pane's colours as React spans.
 *
 * WezTerm writes the grid out with SGR sequences (`ESC [ 38 ; 2 ; r ; g ; b m`)
 * and nothing else that this preview needs: no cursor moves, no scrolling. So
 * this reads SGR and drops every other escape rather than pretending to be a
 * terminal emulator. A pane's content is whatever the remote program printed,
 * which makes it untrusted — it never becomes markup, only text and a colour.
 */

export interface AnsiStyle {
  /** CSS colour, `rgb(r,g,b)` or `rgb(r,g,b)`. */
  color?: string;
  background?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dim?: boolean;
  inverse?: boolean;
  strikethrough?: boolean;
}

export interface AnsiRun {
  text: string;
  style: AnsiStyle;
}

/** One line's runs. Empty lines are `[]`. */
export type AnsiLine = AnsiRun[];

const ESC = "\u001b";

/** A run of printable characters, or an escape sequence starting at `at`. */
function escapeAt(source: string, at: number): number {
  // The index just past the sequence that starts at `at`, or at + 1 when it is
  // a lone ESC or something this parser does not model.
  const next = source[at + 1];
  if (next === "[") {
    let index = at + 2;
    while (index < source.length) {
      const code = source.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index + 1;
      index += 1;
    }
    return source.length;
  }
  if (next === "]") {
    // OSC: ends with BEL or ST.
    let index = at + 2;
    while (index < source.length) {
      if (source[index] === "\u0007") return index + 1;
      if (source[index] === ESC && source[index + 1] === "\\") return index + 2;
      index += 1;
    }
    return source.length;
  }
  return at + 2;
}

const BASE16: Array<[number, number, number]> = [
  [0, 0, 0],
  [205, 0, 0],
  [0, 205, 0],
  [205, 205, 0],
  [0, 0, 238],
  [205, 0, 205],
  [0, 205, 205],
  [229, 229, 229],
  [127, 127, 127],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [92, 92, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];

/** The xterm 256-colour entry `index` as CSS, or undefined when out of range. */
export function ansi256(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined;
  if (index < 16) {
    const [r, g, b] = BASE16[index];
    return `rgb(${r},${g},${b})`;
  }
  if (index < 232) {
    const value = index - 16;
    const steps = [0, 95, 135, 175, 215, 255];
    const r = steps[Math.floor(value / 36)];
    const g = steps[Math.floor((value % 36) / 6)];
    const b = steps[value % 6];
    return `rgb(${r},${g},${b})`;
  }
  const grey = 8 + (index - 232) * 10;
  return `rgb(${grey},${grey},${grey})`;
}

function rgb(parts: number[]): string | undefined {
  if (parts.length < 3) return undefined;
  const [r, g, b] = parts.map((value) => Math.max(0, Math.min(255, Math.trunc(value))));
  if (![r, g, b].every(Number.isFinite)) return undefined;
  return `rgb(${r},${g},${b})`;
}

/** The style after applying one SGR parameter list to `style`. */
function applySgr(style: AnsiStyle, params: string): AnsiStyle {
  const next: AnsiStyle = { ...style };
  const codes = params === "" ? [0] : params.split(";").map((part) => Number(part));
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index];
    if (!Number.isFinite(code)) continue;
    if (code === 0) {
      for (const key of Object.keys(next)) delete next[key as keyof AnsiStyle];
    } else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 7) next.inverse = true;
    else if (code === 9) next.strikethrough = true;
    else if (code === 22) {
      delete next.bold;
      delete next.dim;
    } else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code === 27) delete next.inverse;
    else if (code === 29) delete next.strikethrough;
    else if (code >= 30 && code <= 37) next.color = ansi256(code - 30);
    else if (code === 39) delete next.color;
    else if (code >= 40 && code <= 47) next.background = ansi256(code - 40);
    else if (code === 49) delete next.background;
    else if (code >= 90 && code <= 97) next.color = ansi256(code - 90 + 8);
    else if (code >= 100 && code <= 107) next.background = ansi256(code - 100 + 8);
    else if (code === 38 || code === 48) {
      const target = code === 38 ? "color" : "background";
      const kind = codes[index + 1];
      if (kind === 5) {
        const value = ansi256(codes[index + 2]);
        if (value) next[target] = value;
        index += 2;
      } else if (kind === 2) {
        const value = rgb(codes.slice(index + 2, index + 5));
        if (value) next[target] = value;
        index += 4;
      }
    }
  }
  return next;
}

/** Parse a VT stream into lines of styled runs. */
export function parseAnsi(source: string): AnsiLine[] {
  const lines: AnsiLine[] = [];
  let line: AnsiRun[] = [];
  let style: AnsiStyle = {};
  let text = "";

  const flushText = () => {
    if (text !== "") {
      line.push({ text, style });
      text = "";
    }
  };
  const endLine = () => {
    flushText();
    lines.push(line);
    line = [];
  };

  for (let index = 0; index < source.length; ) {
    const character = source[index];
    if (character === ESC) {
      const end = escapeAt(source, index);
      const body = source.slice(index, end);
      if (body.startsWith(`${ESC}[`) && body.endsWith("m")) {
        flushText();
        style = applySgr(style, body.slice(2, -1));
      }
      // Every other sequence, and a truncated SGR, is dropped: the preview is
      // a reading surface, not a screen.
      index = end;
      continue;
    }
    if (character === "\n") {
      endLine();
      index += 1;
      continue;
    }
    if (character === "\r") {
      index += 1;
      continue;
    }
    text += character;
    index += 1;
  }
  endLine();

  // A trailing newline is the last line's terminator, not an extra blank line.
  if (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();
  return lines;
}
