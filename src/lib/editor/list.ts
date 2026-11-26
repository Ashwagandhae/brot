import {
	EditorView,
	ViewPlugin,
	Decoration,
	type DecorationSet,
	type ViewUpdate,
} from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { RangeSetBuilder, type Extension, type Text } from "@codemirror/state";

const bulletMark = Decoration.mark({
	class: "cm-bullet-marker",
});

function getEnumMark(number: number) {
	const digits = number.toString().length;
	const markText = `${number}.`;

	return Decoration.mark({
		class: "cm-enum-marker",
		attributes: {
			"data-number": markText,
			style: `width: calc(var(--indent-width) + ${(digits - 1) * 10}px)`,
		},
	});
}

function getEnumMarkerNumber(
	node: SyntaxNode,
	doc: Text,
): { type: "auto" | "explicit"; val: number } {
	const markerText = doc.sliceString(node.from, node.to);
	if (markerText !== "+") {
		return { type: "explicit", val: parseInt(markerText, 10) };
	}
	const parent = node.parent;
	if (parent == null) return { type: "auto", val: 0 };

	let prevEnumSibling = parent.prevSibling;
	while (
		prevEnumSibling !== null &&
		prevEnumSibling.name !== "EnumItem" &&
		(prevEnumSibling.name === "Space" || prevEnumSibling.name === "Parbreak")
	) {
		prevEnumSibling = prevEnumSibling.prevSibling;
	}
	if (prevEnumSibling == null) return { type: "auto", val: 1 };
	if (prevEnumSibling.name !== "EnumItem") return { type: "auto", val: 1 };
	if (prevEnumSibling.firstChild == null) return { type: "auto", val: 0 };

	const val = getEnumMarkerNumber(prevEnumSibling.firstChild, doc).val + 1;
	return { type: "auto", val };
}

export const listTheme: Extension = EditorView.theme({
	".cm-bullet-marker": {
		color: "transparent",
		position: "relative",
		display: "inline-block",
		width: "var(--indent-width)",
		fontFamily: "var(--font-prop)",
		fontSize: "var(--font-size)",
		textIndent: "0",
	},
	".cm-bullet-marker::before": {
		content: "'•'",
		color: "var(--text)",
		position: "absolute",
		left: 0,
		fontWeight: "bold",
	},

	".cm-enum-marker": {
		color: "transparent",
		position: "relative",
		display: "inline-block",
		width: "var(--indent-width)",
		fontFamily: "var(--font-prop)",
		fontSize: "var(--font-size)",
		textIndent: "0",
	},
	".cm-enum-marker::before": {
		content: "attr(data-number)",
		color: "var(--text)",
		position: "absolute",
		width: "100px",
		whitespace: "nowrap",
		left: 0,
	},
	".cm-indent-space": {
		display: "inline-block",
		width: "var(--indent-width)",
		fontFamily: "var(--font-prop)",
		fontSize: "var(--font-size)",
		// don't inherit the hanging-indent text-indent from the line: it
		// would shift the contained space (and any cursor mark inside)
		// out of the fixed-width box into the margin
		textIndent: "0",
		// without this the inline-block is as tall as the full line box
		// (font-size * line-height), so an anchor painted on it towers
		// over the glyph-height selection rectangles next to it
		lineHeight: "normal",
	},
	// the space character inside the fixed-width span is collapsed by
	// whitespace processing, so a cursor mark nested inside it paints
	// nothing; color the span itself when it holds the cursor
	".cm-hx-block-cursor .cm-indent-space:has(.cm-hx-cursor)": {
		background: "var(--hx-cursor, var(--text))",
	},
	".cm-hx-block-cursor .cm-indent-space:has(.cm-hx-cursor-primary)": {
		background: "var(--hx-cursor-primary, var(--text))",
	},
	// the cursor mark nests INSIDE the marker span (it has the highest
	// decoration precedence), so reveal the true text with :has(); the
	// descendant selectors are kept for any remaining outer-cursor cases
	".cm-hx-cursor .cm-bullet-marker::before, .cm-hx-cursor .cm-enum-marker::before, .cm-bullet-marker:has(.cm-hx-cursor)::before, .cm-enum-marker:has(.cm-hx-cursor)::before":
		{
			color: "transparent",
		},
	".cm-hx-cursor .cm-bullet-marker, .cm-hx-cursor .cm-enum-marker, .cm-bullet-marker:has(.cm-hx-cursor), .cm-enum-marker:has(.cm-hx-cursor)": {
		color: "var(--hx-cursor-fg, var(--text-cursor))",
	},
});
export const listPlugin: Extension = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;

		constructor(view: EditorView) {
			this.decorations = this.buildDecorations(view);
		}

		update(update: ViewUpdate) {
			if (update.docChanged || update.viewportChanged) {
				this.decorations = this.buildDecorations(update.view);
			}
		}

		buildDecorations(view: EditorView) {
			const builder = new RangeSetBuilder<Decoration>();
			const { doc } = view.state;

			for (const { from, to } of view.visibleRanges) {
				syntaxTree(view.state).iterate({
					from,
					to,
					enter: (node) => {
						if (node.name !== "ListMarker" && node.name !== "EnumMarker") {
							return;
						}

						if (node.name === "ListMarker") {
							builder.add(node.from, node.to, bulletMark);
						} else {
							const enumNumber = getEnumMarkerNumber(node.node, doc);
							if (enumNumber.type === "auto") {
								builder.add(node.from, node.to, getEnumMark(enumNumber.val));
							}
						}
					},
				});
			}

			return builder.finish();
		}
	},
	{
		decorations: (v) => v.decorations,
	},
);
const spaceMark = Decoration.mark({
	class: "cm-indent-space",
});

export const indentPlugin: Extension = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;

		constructor(view: EditorView) {
			this.decorations = this.buildDecorations(view);
		}

		update(update: ViewUpdate) {
			if (
				update.docChanged ||
				update.viewportChanged ||
				syntaxTree(update.state) !== syntaxTree(update.startState)
			) {
				this.decorations = this.buildDecorations(update.view);
			}
		}

		buildDecorations(view: EditorView) {
			const builder = new RangeSetBuilder<Decoration>();
			const { doc } = view.state;

			for (const { from, to } of view.visibleRanges) {
				const rawRanges: { from: number; to: number }[] = [];
				syntaxTree(view.state).iterate({
					from,
					to,
					enter: (node) => {
						if (node.name === "Raw") {
							rawRanges.push({ from: node.from, to: node.to });
							return false;
						}
					},
				});

				for (let pos = from; pos <= to; ) {
					const line = doc.lineAt(pos);
					const lineText = line.text;

					const leadingSpaceMatch = lineText.match(/^ */);
					const spaceCount = leadingSpaceMatch
						? leadingSpaceMatch[0].length
						: 0;

					const inRaw = rawRanges.some(
						(r) => line.from >= r.from && line.from < r.to,
					);

					if (spaceCount > 0 && !inRaw) {
						for (let i = 0; i < spaceCount; i++) {
							builder.add(line.from + i, line.from + i + 1, spaceMark);
						}
					}
					pos = line.to + 1;
				}
			}
			return builder.finish();
		}
	},
	{
		decorations: (v) => v.decorations,
	},
);
