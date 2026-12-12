import { RangeSetBuilder } from "@codemirror/state";
import {
	Decoration,
	EditorView,
	ViewPlugin,
	type DecorationSet,
	type ViewUpdate,
} from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { indentWidth } from "./theme";

export const wrappingPlugin = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = getWrappingDecorations(view);
		}

		update(update: ViewUpdate) {
			if (
				update.docChanged ||
				update.viewportChanged ||
				syntaxTree(update.state) !== syntaxTree(update.startState)
			) {
				this.decorations = getWrappingDecorations(update.view);
			}
		}
	},
	{
		decorations: (v) => v.decorations,
	},
);

function hangingIndent(indent: string) {
	return Decoration.line({
		attributes: {
			style: `text-indent: calc(-1 * (${indent})); padding-inline-start: calc(${indent} + 6px)`,
		},
	});
}

function getWrappingDecorations(view: EditorView) {
	const builder = new RangeSetBuilder<Decoration>();

	// code blocks render spaces at their natural monospace width instead
	// of the widened indent width, so their hanging indent must too
	const rawRanges: { from: number; to: number }[] = [];
	for (const { from, to } of view.visibleRanges) {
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
	}

	for (const block of view.viewportLineBlocks) {
		const line = view.state.doc.lineAt(block.from);

		const inRaw = rawRanges.some(
			(range) => line.from >= range.from && line.from < range.to,
		);

		if (inRaw) {
			const spaces = line.text.match(/^ */)?.[0].length ?? 0;
			if (spaces === 0) continue;
			// the line's base font is the mono font, so ch matches the
			// rendered width of the leading spaces
			builder.add(line.from, line.from, hangingIndent(`${spaces}ch`));
			continue;
		}

		// a marker only counts with the trailing space typst requires (or
		// at line end, mid-typing), so prose like "-5" or "1979." doesn't
		// pick up a hanging indent
		const matches = line.text.match(/^(\s*)(?:(-|\+|(\d+)\.|\/\s+\S+:)(?=\s|$))?/);
		if (matches == null) continue;

		const [, leading, marker, digits] = matches;

		// leading spaces are rendered at --indent-width each (cm-indent-space)
		let px = leading.length * indentWidth;

		// marker widths are estimates that err on the shallow side (the
		// space after the marker is not counted, and multi-digit auto
		// enums render wider than the "+" we see here), so continuation
		// lines never end up deeper than the first line's text
		if (marker != null) {
			if (digits != null) {
				// auto enum markers render at indentWidth + (digits - 1) * 10px
				px += indentWidth + (digits.length - 1) * 10;
			} else if (marker === "-" || marker === "+") {
				// bullet/auto-enum markers render at indentWidth
				px += indentWidth;
			} else {
				// term list ("/ name:"): approximate per character
				px += marker.length * indentWidth;
			}
		}

		if (px === 0) continue;

		builder.add(line.from, line.from, hangingIndent(`${px}px`));
	}
	return builder.finish();
}
