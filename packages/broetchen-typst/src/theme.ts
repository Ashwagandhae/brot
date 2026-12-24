import { EditorView } from "codemirror";
export const indentWidth = 12;

export const theme = EditorView.theme(
	{
		"&": {
			backgroundColor: "transparent",
			"--text": "oklch(0.85 0 0)",
			"--text-string": "oklch(0.7 0.2 140)",
			"--text-cursor": "oklch(0 0 0)",
			"--back": "oklch(0.26 0 0)",
			"--back-1": "oklch(0.35 0 0)",
			"--back-translucent": "oklch(1 0 0 / 0.1)",
			"--back-translucent-1": "oklch(1 0 0 / 0.05)",
			"--font-prop": "Atkinson Hyperlegible Next Variable",
			"--font-mono": "JetBrains Mono Variable",
			"--font-size-mono": "calc(0.9 * var(--font-size))",
			"--indent-width": `${indentWidth}px`,
			"--link-color": "oklch(0.8 0.15 260)",
			"--highlight-color": "oklch(0.3 0.15 110)",
			"--line-color": "oklch(0.6 0 0)",
			"--pad": "4px",
			// anchor/selection colors matching ~/.config/helix themes
			// (onedark-normal: blues)
			"--hx-cursor-fg": "#282C34",
			"--hx-cursor": "#7489CF",
			"--hx-cursor-primary": "#A5BAF5",
			"--hx-sel": "#353C4D",
			"--hx-sel-primary": "#3E4A66",
			color: "var(--text)",
			height: "auto",
			margin: "auto",
			maxWidth: "60em",
		},
		"&.cm-editor.cm-focused": {
			outline: "none",
		},
		".cm-scroller": {
			overflow: "visible",
		},
		".cm-content": {
			caretColor: "oklch(1 0 0)",
			fontFamily: "var(--font-mono)",
			fontSize: "var(--font-size-mono)",
			lineHeight: "1.6",
			// horizontal padding lives here (not NoteView) so the history
			// change gutter can replace it; 4px matches the base theme
			padding: "4px 8px",
		},
		"&.cm-focused .cm-cursor": {
			borderLeftColor: "oklch(1 0 0)",
		},
		// mirror the base theme's exact selectors: its light/focused rules
		// have 5-class specificity and would otherwise keep painting the
		// selection layer in codemirror's default lavender
		"& .cm-selectionBackground": {
			background: "var(--hx-sel)",
		},
		"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
			{
				background: "var(--hx-sel)",
			},
		"::selection": {
			backgroundColor: "var(--hx-sel)",
		},
		// select mode (onedark-select: golds)
		".cm-hx-select": {
			"--hx-cursor": "#C79B57",
			"--hx-cursor-primary": "#EFC283",
			"--hx-sel": "#453E2E",
			"--hx-sel-primary": "#5A4B32",
		},
		".cm-hx-selection": {
			backgroundColor: "var(--hx-sel)",
		},
		".cm-hx-selection-primary": {
			backgroundColor: "var(--hx-sel-primary)",
		},
		"&.cm-focused .cm-hx-selection-primary-rect": {
			background: "var(--hx-sel-primary)",
		},
		".cm-gutters": {
			color: "oklch(0.8 0 0)",
			borderRight: "1px solid #333",
		},
		".cm-hx-block-cursor .cm-hx-cursor": {
			background: "var(--hx-cursor)",
		},
		".cm-hx-block-cursor span.cm-hx-cursor ": {
			background: "var(--hx-cursor)",
			color: "var(--hx-cursor-fg)",
		},
		".cm-hx-block-cursor .cm-hx-cursor-primary": {
			background: "var(--hx-cursor-primary)",
		},
		".cm-hx-block-cursor span.cm-hx-cursor-primary": {
			background: "var(--hx-cursor-primary)",
			color: "var(--hx-cursor-fg)",
		},
		// spans nested inside the anchor (heading text, syntax highlighting,
		// links...) set their own color, which beats the inherited cursor
		// foreground; force everything under the anchor to the cursor color
		".cm-hx-block-cursor span.cm-hx-cursor span": {
			color: "var(--hx-cursor-fg)",
		},
		".cm-hx-status-panel": {
			fontFamily: "var(--font-mono)",
			display: "none",
		},
		".cm-panels": {
			position: "fixed",
			bottom: "0px",
			background: "transparent",
		},
		".cm-panels:has(.cm-panel-open)": {
			background: "var(--back)",
		},
		".cm-tooltip.cm-tooltip-lint": {
			fontFamily: "var(--font-prop)",
			fontSize: "14px",
			// width must not depend on the tooltip's position: the default
			// shrink-to-fit width (viewport minus left edge) feeds back into
			// codemirror's measure/position loop and makes the tooltip drift
			width: "max-content",
			maxWidth: "min(90vw, 80ch)",
		},
		".cm-diagnostic": {
			fontFamily: "var(--font-prop)",
			fontSize: "14px",
		},
		".cm-line": {
			padding: "0px",
		},
		".cm-foldPlaceholder": {
			background: "var(--back-translucent)",
			border: "none",
			color: "var(--text)",
		},
		".cm-hx-command-panel": {
			fontFamily: "var(--font-mono)",
		},
		".cm-hx-command-panel-label": {
			fontFamily: "var(--font-prop)",
			background: "var(--back-1)",
			padding: "0px 4px",
			borderRadius: "0px 8px 8px 0px",
		},
		".cm-hx-command-input": {
			fontFamily: "var(--font-mono)",
			paddingLeft: "4px",
		},
	},
	{ dark: true },
);
