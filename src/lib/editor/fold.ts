import { syntaxTree, foldService } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { type SyntaxNode } from "@lezer/common";
import { getMarkerLevel } from "./heading";

export const syntaxNodeFoldService = foldService.of(
	(state, lineStart, lineEnd) => {
		let foldRange: { from: number; to: number } | null = null;

		const tree = syntaxTree(state);

		tree.iterate({
			from: lineStart,
			to: lineEnd,
			enter: (node) => true,
			leave: (node) => {
				if (foldRange) {
					return false;
				}
				if (
					node.name == "Raw" ||
					node.name == "EnumItem" ||
					node.name == "ListItem"
				) {
					const nodeStartLine = state.doc.lineAt(node.from).number;
					const currentLine = state.doc.lineAt(lineStart).number;

					if (currentLine !== nodeStartLine) {
						return;
					}

					const endLine = state.doc.lineAt(node.to).number;

					if (endLine > nodeStartLine) {
						const firstLineEnd = state.doc.lineAt(node.from).to;

						foldRange = { from: firstLineEnd, to: node.to };
						return false;
					}
				}
				if (node.name == "Hash") {
					let nextSibling = node.node.nextSibling;
					if (nextSibling == null) return;
					foldRange = { from: nextSibling.from, to: nextSibling.to };
					return false;
				}
				if (node.name == "LetBinding" || node.name == "FuncCall") {
					let lastChild = node.node.lastChild;
					if (lastChild == null) return;
					foldRange = { from: lastChild.from, to: lastChild.to };
					return false;
				}
				if (node.name == "Heading") {
					const range = getHeadingRange(node.node, state);
					if (range == null) return;
					const nodeStartLine = state.doc.lineAt(range.from).number;
					const currentLine = state.doc.lineAt(lineStart).number;

					if (currentLine !== nodeStartLine) {
						return;
					}

					const endLine = state.doc.lineAt(range.to - 1);

					if (endLine.number > nodeStartLine) {
						const firstLineEnd = state.doc.lineAt(range.from).to;

						foldRange = { from: firstLineEnd, to: endLine.to };
						return false;
					}
				}
			},
		});

		return foldRange;
	},
);
function getHeadingLevel(node: SyntaxNode, state: EditorState): number | null {
	if (node.name != "Heading") return null;
	const markerNode = node.node.getChild("HeadingMarker");

	if (markerNode == null) {
		return null;
	}
	let level = getMarkerLevel(markerNode, state);
	return level;
}

function getHeadingRange(
	headingNode: SyntaxNode,
	state: EditorState,
): { from: number; to: number } | null {
	let level = getHeadingLevel(headingNode, state);
	if (level == null) return null;

	let currentNode = headingNode;
	while (
		currentNode.nextSibling != null &&
		(getHeadingLevel(currentNode.nextSibling, state) ?? 100) > level
	) {
		currentNode = currentNode.nextSibling;
	}
	return {
		from: headingNode.to,
		to: currentNode.to,
	};
}
