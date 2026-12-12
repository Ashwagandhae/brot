import { EditorSelection, type StateCommand } from "@codemirror/state";
import { helixModeInfo } from "broetchen-helix";

/// Enter inside a typst list continues the bullet on the new line, and
/// Enter on an empty bullet clears it. A bare StateCommand so hosts
/// compose it into their own Enter keymap (after completion accept,
/// before the default newline). Without helix, or in insert mode, it
/// applies; in other helix modes it swallows Enter.
export const insertNewlineContinueTypstList: StateCommand = ({
	state,
	dispatch,
}) => {
	if (state.readOnly) return false;

	const mode = helixModeInfo(state);
	if (mode != null && mode.major !== "insert") return true;

	const changes = state.changeByRange((range) => {
		const line = state.doc.lineAt(range.head);

		const match = line.text.match(/^(\s*)([-+]\s)?/);
		const indent = match ? match[1] : "";
		const marker = match && match[2] ? match[2] : "";

		if (marker && line.text.trim() === marker.trim()) {
			return {
				changes: {
					from: line.from + indent.length,
					to: line.to,
					insert: "",
				},

				range: EditorSelection.cursor(line.from + indent.length),
			};
		}

		const prefix = indent + marker;

		return {
			changes: { from: range.from, to: range.to, insert: "\n" + prefix },
			range: EditorSelection.cursor(range.from + 1 + prefix.length),
		};
	});

	if (dispatch) {
		dispatch(
			state.update(changes, { scrollIntoView: true, userEvent: "input" }),
		);
	}

	return true;
};
