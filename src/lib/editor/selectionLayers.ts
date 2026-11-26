import {
	Direction,
	EditorView,
	layer,
	RectangleMarker,
	type ViewUpdate,
} from "@codemirror/view";
import {
	EditorSelection,
	findClusterBreak,
	type SelectionRange,
} from "@codemirror/state";

// replicates @codemirror/view's internal getBase for RectangleMarker coords
function layerBase(view: EditorView) {
	const rect = view.scrollDOM.getBoundingClientRect();
	const left =
		view.textDirection === Direction.LTR
			? rect.left
			: rect.right - view.scrollDOM.clientWidth * view.scaleX;
	return {
		left: left - view.scrollDOM.scrollLeft * view.scaleX,
		top: rect.top - view.scrollDOM.scrollTop * view.scaleY,
	};
}

function rangeRects(
	view: EditorView,
	className: string,
	range: SelectionRange,
): readonly RectangleMarker[] {
	const doc = view.state.doc;
	const from = range.from;
	let to = range.to;
	let tail = false;

	// when a selection ends just past a newline, codemirror measures its
	// end on the NEXT line and paints a band over that line's top (the
	// gap between its line box and its glyph boxes); clamp the range to
	// the newline and draw the line-end tail ourselves instead
	if (to > from && to === doc.lineAt(to).from) {
		to -= 1;
		tail = true;
	}

	const markers: RectangleMarker[] = [];

	if (to > from) {
		markers.push(
			...RectangleMarker.forRange(
				view,
				className,
				EditorSelection.range(from, to),
			),
		);
	}

	if (tail) {
		// `to` is now the newline position == end of its line's text
		const coords = view.coordsAtPos(to, -1);
		if (coords) {
			const base = layerBase(view);
			const right = view.contentDOM.getBoundingClientRect().right;
			markers.push(
				new RectangleMarker(
					className,
					coords.right - base.left,
					coords.top - base.top,
					Math.max(0, right - coords.right),
					coords.bottom - coords.top,
				),
			);
		}
	}

	return markers;
}

function shouldUpdate(update: ViewUpdate) {
	return (
		update.docChanged ||
		update.selectionSet ||
		update.viewportChanged ||
		update.geometryChanged
	);
}

export const helixSelectionLayers = [
	// hide the built-in selection layer; it is replaced by the two layers
	// below, which use newline-clamped geometry
	EditorView.theme({
		".cm-selectionLayer": { display: "none" },
	}),
	// primary selection, listed first so it paints above the secondary layer
	layer({
		above: false,
		class: "cm-hx-primary-selection-layer",
		markers(view) {
			const main = view.state.selection.main;
			if (main.empty) return [];
			// a 1-character range is just the normal-mode anchor, not a
			// real selection; painting the full-height rect behind it
			// makes the anchor look selection-colored on tall lines
			const line = view.state.doc.lineAt(main.from);
			const nextBreak =
				main.from < line.to
					? line.from + findClusterBreak(line.text, main.from - line.from)
					: main.from + 1;
			if (main.to <= nextBreak) return [];
			return rangeRects(view, "cm-hx-selection-primary-rect", main);
		},
		update: shouldUpdate,
	}),
	// all selection ranges (secondary color)
	layer({
		above: false,
		class: "cm-hx-selection-layer",
		markers(view) {
			return view.state.selection.ranges.flatMap((range) =>
				range.empty ? [] : rangeRects(view, "cm-selectionBackground", range),
			);
		},
		update: shouldUpdate,
	}),
];
