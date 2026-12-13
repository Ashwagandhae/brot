# broetchen extension

A Firefox extension that edits any `<textarea>` or `<input type="text">`
with the broetchen (helix + typst) editor, overlaid in place.

## Build & install

```sh
npm install            # from the repo root (workspace)
cd extension && npm run build
```

Load in Firefox: `about:debugging` → This Firefox → Load Temporary
Add-on → pick `extension/dist/manifest.json`. Temporary loads point at
dist/, so after a rebuild the card's Reload button picks up changes;
they vanish on browser exit.

For a permanent install (Firefox forks like Zen; needs
`xpinstall.signatures.required=false` in about:config): bump `version`
in manifest.json, `npm run package`, then about:addons → gear →
Install Add-on From File → `broetchen.xpi`. A permanent install is a
copy — repeat this to pick up code changes.

For development in your own browser, prefer a temporary load
(about:debugging → Load Temporary Add-on → dist/manifest.json): it
reads from dist/, so after `npm run build` the card's Reload button
picks up changes without reinstalling.

## Use

- Focus a text field, press **Ctrl+Period** (configurable under
  about:addons → gear → Manage Extension Shortcuts). The broetchen
  editor opens over the field, mimicking its font and colors, seeded
  with its text. All broetchen-helix keybinds work. Firefox's shortcut
  manager caps combos at two modifiers — for hyper/super keys (e.g. a
  Raycast hyper key) set the extra shortcut on the extension's options
  page (about:addons → broetchen → Preferences), which accepts any
  combination.
- **cmd+enter** (insert or normal mode), `:w` or `:wq` submit the
  output back into the field. `:q` closes without submitting. Clicking
  the page outside puts the editor away without losing state.
- **space i** toggles raw text ↔ rich typst input mode.
- **space o** then `space`/`m`/`h`/`t` picks the rich output:
  rendered-html-to-text / markdown / html / typst source. Raw mode
  always outputs the raw text. Mode changes show in a corner bubble.
- The helix command line appears in a strip outside the field's box
  (below it, or above near the bottom screen edge) and hides when
  unused.

## Behavior notes

- Input/output modes are saved per UI element (zapper-style CSS
  fingerprint via `@medv/finder`, keyed by origin) when you submit, and
  restored next time you edit "the same box". Defaults to raw.
- Each concrete element keeps its editor alive (hidden) for the page
  session: reopening seeds the current field text as an undoable
  change, so `u` steps back through your previous submissions. This
  history intentionally dies with the page.
- Rich mode degrades gracefully: previews and the rich/markdown/html
  outputs need a local brot daemon (`http://localhost:4242`); without
  one the editor still works and those outputs fall back to typst
  source with a bubble notice.
- Single-line inputs reject newlines; Enter does nothing in insert
  mode there.
- Transparent fields inherit the first painted ancestor background,
  and illegible text/background pairs (contrast below 3:1) are
  adjusted toward a dark theme.
- No mode/position bar — cursor colors signal the mode; only the
  command line appears, in the mimicked colors, when in use.

## Architecture

`content.js` (page world) finds the focused field, measures its
geometry/styles, and positions an extension-page iframe over it —
wasm-friendly CSP lives there, not in the page. `editor.html` runs the
CodeMirror editor built from the broetchen packages and talks to the
parent via postMessage (`src/protocol.ts`). The daemon previewer
mirrors brot's, over fetch (`POST /message`).

## Testing

`npm test` builds and runs `test/run.mjs` (both engines in parallel)
and `test/geometry.mjs`, a window-mode matrix: eight field positions x
overlay/grown/split modes asserting alignment, on-screen clamping,
strip side and bubble placement. Use `node test/run.mjs chrome` for a
single engine; firefox needs `npx playwright install firefox` once. It
drives the real content script through a browser-API shim —
keyboard-only, no synthetic clicks — covering focus handoff, all submit
paths, mode/output switching, settings persistence, buffer history,
contenteditable write-back, the custom shortcut, visual contracts
(schemes, panels, selection vars) and the daemon-free conversions.
