# brötchen

CodeMirror 6 packages extracted from [brot](../). Pure TypeScript source
exports, no build step; your bundler compiles them.

- **broetchen-typst** — typst rich-text editing: the `typst()` language
  (incremental wasm parser), inline markup / list / heading rendering,
  folds, themes, copy/paste conversions (pandoc), and the
  `selectionHtmlRenderer` / `typstClipboard` facets that integrations
  fulfill.
- **broetchen-typst-preview** — the live preview decorations. No I/O of
  its own: `typstPreview(factory)` takes your `TypstPreviewer`
  implementation (`updateSource`, `selectionHtml`, `closeEditorView`)
  per editor view, and also fulfills broetchen-typst's copy-as-html
  renderer. Brot implements it over its daemon; anything that compiles
  typst works.
- **broetchen-helix** — helix modal keybindings for any CM6 editor:
  `helix(options)` with host hooks (`openLink`, `readClipboardText`,
  `insertSnippet`, `copySelection`/`pasteSelection`, `history`), plus
  `helixSelectionLayers` and the mode helpers. Language-agnostic.

## Consuming from another app

```jsonc
// package.json (until these are published)
"broetchen-typst": "file:../brot/packages/broetchen-typst",
"broetchen-helix": "file:../brot/packages/broetchen-helix",
```

```ts
const view = new EditorView({
	doc: source,
	parent: element,
	extensions: [
		typst(),
		theme,
		inlineMarkupTheme, inlineMarkupPlugin,
		listTheme, listPlugin, indentPlugin,
		dynamicHeadingSizes, dynamicHeadingTheme,
		wrappingPlugin,
		helix({ /* hooks */ }),
		helixSelectionLayers,
		// optional, when you have a previewer:
		typstPreview((viewId) => new MyPreviewer(viewId)),
	],
});
```

### Bundler requirements

- `vite-plugin-wasm` plus this alias (the typst parser's wasm lives in a
  subpath the package's exports map doesn't expose):

  ```ts
  { find: "@codemirror-lang-typst/wasm/typst_syntax.js",
    replacement: ".../node_modules/codemirror-lang-typst/wasm/typst_syntax.js" }
  ```

- Top-level await: with a modern vite, `build: { target: "esnext" }` is
  sufficient. `vite-plugin-top-level-await` is NOT needed and has been
  seen to fail against vite 6 (swc "missing field `type`").

### One copy of CodeMirror, non-negotiable

All `@codemirror/*` packages are peerDependencies because CM compares
facets and fields by class identity: two copies of `@codemirror/state`
produce "Unrecognized extension value in extension set". With `file:`
symlinked packages, node's resolver WILL find a second copy through the
symlink unless you dedupe:

```ts
resolve: {
	dedupe: [
		"@codemirror/state", "@codemirror/view", "@codemirror/language",
		"@codemirror/commands", "@codemirror/search", "@codemirror/lint",
		"@codemirror/language-data", "@lezer/common", "@lezer/highlight",
		"codemirror", "codemirror-lang-typst",
	],
}
```

Dedupe fixes the runtime; TypeScript may still resolve the packages'
types against brot's own node_modules copy and complain that two
structurally identical CM types differ. Harmless — cast at the seam
(e.g. `Parameters<typeof helixModeInfo>[0]`) or dedupe at the
package-manager level instead of vite's.

### Custom keybindings

`helix({ bindings })` merges per-mode key overrides over the built-ins;
`null` unbinds a key. Commands get a plain `(view, { count })` shape —
the library handles returning to normal/select mode afterward (opt out
with `exitMode: false`) and undo grouping (`checkpoint: true`):

```ts
helix({
	bindings: {
		space: {
			e: (view) => openAttachmentPicker(),
			s: { run: insertSignature, checkpoint: true },
			c: null, // unbind the built-in comment toggle
		},
	},
});
```

Modes: `insert`, `normal`, `goto`, `match`, `space`, `view`, `copy`,
`paste`, `pasteBefore`, `history`. Insert-mode bindings stay in insert
mode by default (`exitMode: true` leaves to normal first) and ignore
`checkpoint` — the running insert session already groups their edits.
A key like `"Mod-Enter"` bound in both `insert` and `normal` gives a
submit action that works mid-typing and from normal mode.

### Scrolloff

Helix keeps the cursor away from the editor's edges when scrolling
(100px vertically by default). Tune with
`helix({ scrollMargin: { x: 0, y: 48 } })` or a single number for both
axes; `scrollMargin: false` falls back to codemirror's 5px default.

### Mode colors

Helix ships mode-distinguishing colors by default (normal blues, select
golds) through `--hx-cursor`, `--hx-cursor-primary`, `--hx-sel`,
`--hx-sel-primary`, `--hx-cursor-fg`. Override individual colors with
`helix({ modeColors: { select: { cursor: "#..." } } })`, disable
entirely with `modeColors: false`, or just redefine the `--hx-*`
variables in CSS (a theme at higher precedence wins, which is how brot
applies its own palette).

### Combining helix with @codemirror/autocomplete

`autocompletion()` mounts its keymap at `Prec.highest` and consumes
Escape even while a completion query is only PENDING (nothing visible
yet) — right after typing, that strands insert mode for one keypress.
Order your own `Prec.highest` keymap BEFORE `autocompletion()`, and on
Escape close pending-but-inactive completions while returning `false`
so helix still receives the mode transition.

Helix's block cursor is a real 1-character selection, which touches
completion in one more way: at line end the block spans the trailing
NEWLINE, and completion `apply` implementations that replace up to the
selection's end will merge the next line up. If you use such an apply
(including some defaults), clamp the replacement's end to the line of
`from`.

The library's async selection widening is annotated with
`userEvent: "select"`, which lets completion map ACTIVE results across
it — but a still-PENDING query (the ~50ms activation window after a
keystroke) is cancelled by ANY non-typing selection change regardless
of annotation. Two remedies:

- `helix({ deferSelectionWidening: (state) => completionStatus(state) != null })`
  holds the widening off (retried every 50ms) while a completion is
  pending or active. In field testing this narrows the window
  substantially but not to zero;
- completion-critical hosts should add a restart shim as well: an
  update listener that calls `startCompletion` when it sees
  `selectionSet && !docChanged` kill a pending query within ~300ms of
  an `input.type`.

### Panels

The `:` command prompt, `/` search, and `s` select-regex all read their
input through broetchen-helix's command panel. Hiding `.cm-panels`
wholesale makes those keys type into an invisible input; a host that
wants its own statusline should hide only `.cm-hx-status-panel`.

### Theming

Everything keys off CSS custom properties on an ancestor element:
`--font-prop`, `--font-mono`, `--font-size`, `--font-size-mono`,
`--text`, `--text-weak`, `--text-strong`, `--back` (full set in brot's
`src/global.css`). Highlighting colors come from whatever
`syntaxHighlighting(...)` style the host adds (brot layers
one-dark plus its font-switching `tagHighlight`).
