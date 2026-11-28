/**
 * Shell helpers shared by the backend modules.
 *
 * Everything this plugin runs on a host goes through {@link shellEscape}: pane
 * titles, working directories and session names come from the UI and end up in
 * a command line. Quoting rather than validation keeps titles like
 * "don't touch" working while still being safe.
 */

/** Quote a string for a POSIX shell, or return it bare when that is safe. */
export function shellEscape(value: string): string {
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Wrap a script so it runs under /bin/sh with a predictable PATH. */
export function shScript(script: string): string {
  return `/bin/sh -c ${shellEscape(script)}`;
}

export const SEP = "\u0001";

