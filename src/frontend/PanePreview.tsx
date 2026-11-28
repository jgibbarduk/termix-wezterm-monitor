import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Send } from "lucide-react";
import { useToast, useTranslation } from "@termix-ssh/plugin-sdk/frontend";
import { fetchPaneText, sendText } from "./api.js";

/**
 * WezTerm's `get-text --format html` emits a `<pre>` with inline `style`
 * attributes and `<span>`s, and nothing else. That is a small, fixed shape, so
 * it is checked here rather than trusted: a pane's content is whatever the
 * remote program printed, which makes it untrusted input. Anything outside the
 * allowed tag and style set is dropped and the pane is shown as plain text.
 */
const ALLOWED_STYLE = /^(color|background-color|font-style|font-weight|text-decoration)$/;

export function sanitizePaneHtml(html: string): string | null {
  const trimmed = html.trim();
  if (!trimmed.startsWith("<pre")) return null;

  const parsed = new DOMParser().parseFromString(trimmed, "text/html");
  const pre = parsed.body.querySelector("pre");
  if (!pre) return null;

  // The body must be exactly one <pre> and nothing else: `querySelector("pre")`
  // alone would miss a sibling like `<pre>x</pre><script>…</script>`.
  const topLevel = [...parsed.body.childNodes].filter(
    (node) =>
      node.nodeType !== Node.TEXT_NODE || (node.textContent ?? "").trim() !== "",
  );
  if (topLevel.length !== 1 || topLevel[0] !== pre) return null;

  // Only spans inside the pre, and only the attributes get-text produces.
  for (const element of [pre, ...pre.querySelectorAll("*")]) {
    if (element !== pre && element.tagName !== "SPAN") return null;
    for (const attribute of [...element.attributes]) {
      if (attribute.name !== "style") return null;
      for (const rule of attribute.value.split(";")) {
        const property = rule.split(":")[0]?.trim().toLowerCase();
        if (property && !ALLOWED_STYLE.test(property)) return null;
        // A url() or expression() in a value would be a way out.
        if (/url|expression|javascript/i.test(rule)) return null;
      }
    }
  }
  return parsed.body.innerHTML;
}

/**
 * A pane's recent text, rendered as plain preformatted text, plus a box to
 * send input into that pane.
 *
 * WezTerm's `cli get-text` returns the rendered grid, escape codes already
 * consumed by the mux, so this needs no terminal emulator to display. Keeping
 * it plain means the preview costs one fetch instead of a nested terminal.
 */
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
  // Kept as plain text for the fallback, and as sanitised markup when the
  // pane's own colours are usable.
  const safeMarkup = text ? sanitizePaneHtml(text) : null;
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
        const next = await fetchPaneText(hostId, id, 200, "html");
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
      {safeMarkup ? (
        <div
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-[11px] leading-relaxed [&_pre]:!bg-transparent"
          // Sanitised above: only <pre>/<span> with colour and font styles.
          dangerouslySetInnerHTML={{ __html: safeMarkup }}
        />
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all bg-surface p-3 font-mono text-[11px] leading-relaxed">
          {text || (error ? "" : t("tab.empty"))}
        </pre>
      )}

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
