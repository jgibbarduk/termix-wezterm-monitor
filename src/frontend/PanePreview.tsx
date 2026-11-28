import { useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { useToast, useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import { fetchPaneText, sendText } from "./api.js";
import { parseAnsi, type AnsiStyle } from "./ansi.js";

/** The style an SGR run carries, as CSS the preview can hand to a span. */
function runStyle(style: AnsiStyle): React.CSSProperties | undefined {
  const css: React.CSSProperties = {};
  // Inverse swaps the two, so a run that sets only one still reads right.
  const color = style.inverse ? style.background : style.color;
  const background = style.inverse ? style.color : style.background;
  if (color) css.color = color;
  if (background) css.backgroundColor = background;
  if (style.bold) css.fontWeight = 700;
  if (style.italic) css.fontStyle = "italic";
  if (style.dim) css.opacity = 0.65;
  if (style.strikethrough) css.textDecoration = "line-through";
  if (style.underline) {
    css.textDecoration = style.strikethrough ? "underline line-through" : "underline";
  }
  return Object.keys(css).length === 0 ? undefined : css;
}

/** A pane's recent text, coloured, plus a box to send input into that pane. */
export function PanePreview({
  hostId,
  paneRef,
  visible,
}: {
  hostId: number;
  paneRef: string | null;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [text, setText] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (paneRef === null || !visible) return;
    const id = paneRef;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Back off after a failure so a closed pane or a downed host is not polled
    // every 3 seconds forever.
    let delay = 3_000;

    async function tick() {
      try {
        const next = await fetchPaneText(hostId, id, 200, "vt");
        if (!cancelled) {
          setText(next);
          setError(null);
          delay = 3_000;
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          delay = Math.min(delay * 2, 60_000);
        }
      }
      if (!cancelled) timer = setTimeout(tick, delay);
    }

    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hostId, paneRef, visible, nonce]);

  const lines = useMemo(() => parseAnsi(text), [text]);

  if (paneRef === null) {
    return null;
  }

  async function submit() {
    if (!input.trim() || paneRef === null) return;
    setSending(true);
    try {
      // Runs the text as a command: --no-paste plus --enter, so the program
      // receives it like typing rather than as a bracketed paste.
      await sendText(hostId, paneRef, input, true);
      setInput("");
      setNonce((value) => value + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <span className="text-xs text-muted-foreground">
          {t("card.title")} · {paneRef}
        </span>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setNonce((value) => value + 1);
          }}
          className="text-muted-foreground hover:text-foreground"
          aria-label={t("actions.refresh")}
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <RefreshCw className="size-3.5" />
          )}
        </button>
      </div>

      {error && <p className="px-3 py-1 text-xs text-destructive">{error}</p>}
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-surface p-3 font-mono text-[11px] leading-relaxed">
        {text === "" ? (
          error ? "" : t("tab.empty")
        ) : (
          lines.map((line, lineIndex) => (
            <span key={lineIndex}>
              {line.map((run, runIndex) => (
                <span key={runIndex} style={runStyle(run.style)}>
                  {run.text}
                </span>
              ))}
              {lineIndex < lines.length - 1 ? "\n" : null}
            </span>
          ))
        )}
      </pre>

      <form
        className="flex items-center gap-1.5 border-t border-border p-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={t("actions.sendPlaceholder")}
          aria-label={t("actions.send")}
          className="min-w-0 flex-1 rounded-md border border-border bg-transparent px-2 py-1 font-mono text-[11px] outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          aria-label={t("actions.send")}
          className="rounded-md border border-border px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          {sending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Send className="size-3.5" />
          )}
        </button>
      </form>
    </div>
  );
}
