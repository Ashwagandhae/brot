import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder } from "@codemirror/state";
import {
	Decoration,
	EditorView,
	ViewPlugin,
	type DecorationSet,
	type ViewUpdate,
} from "@codemirror/view";

const rawLine = Decoration.line({ class: "bx-raw-line" });

/// prose follows the page font, so code must opt in: mark every line
/// of a fenced raw block (inline raw is covered by the monospace tag)
function buildRawLines(view: EditorView): DecorationSet {
	const builder = new RangeSetBuilder<Decoration>();
	const doc = view.state.doc;
	let lastLine = -1;
	for (const { from, to } of view.visibleRanges) {
		syntaxTree(view.state).iterate({
			from,
			to,
			enter: (node) => {
				if (node.name !== "Raw") return;
				if (doc.sliceString(node.from, node.from + 3) !== "```") return false;
				const first = doc.lineAt(node.from).number;
				const last = doc.lineAt(Math.min(node.to, doc.length)).number;
				for (let n = Math.max(first, lastLine + 1); n <= last; n++) {
					builder.add(doc.line(n).from, doc.line(n).from, rawLine);
				}
				lastLine = Math.max(lastLine, last);
				return false;
			},
		});
	}
	return builder.finish();
}

export const rawLinesPlugin = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;
		constructor(view: EditorView) {
			this.decorations = buildRawLines(view);
		}
		update(update: ViewUpdate) {
			if (
				update.docChanged ||
				update.viewportChanged ||
				syntaxTree(update.state) !== syntaxTree(update.startState)
			) {
				this.decorations = buildRawLines(update.view);
			}
		}
	},
	{ decorations: (plugin) => plugin.decorations },
);
