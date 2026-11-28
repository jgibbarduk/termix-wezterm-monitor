# Screenshots

`panel.svg` is a placeholder. Replace it with a real capture when one exists.

## Taking one

1. Open Termix at a host with **WezTerm Monitor** enabled.
2. Open the plugin: a host's right-click menu → **WezTerm**, or `⌘K` → "WezTerm".
3. Select a pane so the preview is filled.
4. Capture the window (macOS: `⌘⇧4`, then Space to grab the window).

Save it as `panel.png` and point the README at it:

```md
![WezTerm Monitor](docs/screenshots/panel.png)
```

## What the picture should show

- the window → tab → pane tree, with a window expanded
- a live preview of a selected pane
- the send box under the preview

Avoid capturing anything personal: real hostnames, IP addresses, user paths,
tokens or work content. Crop or pick a neutral pane.

## Why a placeholder and not an auto-capture

The plugin's surfaces sit behind Termix's sign-in, which is delegated to
Authelia with a second factor. A screenshot therefore needs a signed-in browser
session; a headless capture of the login redirect is what you get without one.
