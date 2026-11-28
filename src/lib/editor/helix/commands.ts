/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org.
 * Modified by Julian Bauer in 2026.
 */
import { type Command, EditorView } from "@codemirror/view";
import {
	MinorMode,
	ModeType,
	type NonInsertMode,
	type NormalLikeMode,
} from "./entities";
import {
	EditorSelection,
	type EditorState,
	type SelectionRange,
	type Text,
	countColumn,
	findClusterBreak,
} from "@codemirror/state";
import {
	defaultYankRegister,
	modeEffect,
	modeField,
	yankEffect,
} from "./state";
import { matchBrackets, syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { cursorLineStart, selectLineStart } from "@codemirror/commands";
import { SearchQuery } from "@codemirror/search";

export type ViewLike = {
	state: EditorState;
	dispatch: EditorView["dispatch"];
};

export type ViewProxy = ViewLike & { original: EditorView };

export const MODE_EFF = {
	NORMAL: modeEffect.of({
		type: ModeType.Normal,
		minor: MinorMode.Normal,
	}),
	SELECT: modeEffect.of({
		type: ModeType.Select,
		minor: MinorMode.Normal,
	}),
	INSERT: modeEffect.of({ type: ModeType.Insert }),
};

function moveByChar(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const select = mode.type === ModeType.Select;

	const next = select
		? selectByChar(view, mode, forward)
		: cursorByChar(view, mode, forward);

	if (view.state.selection.eq(next)) {
		return false;
	}

	view.dispatch({
		selection: next,
		effects: resetCount(mode),
		scrollIntoView: true,
	});

	return true;
}

export function withHelixSelection(view: EditorView, command: Command) {
	view.dispatch({
		selection: mapSel(view.state.selection, (range) =>
			cmSelToInternal(range, view),
		),
	});

	const result = command(view);

	view.dispatch({
		selection: mapSel(view.state.selection, (range) =>
			internalSelToCM(range, view.state.doc),
		),
	});

	return result;
}

export function cmSelToInternal(
	range: SelectionRange,
	viewOrDoc: EditorView | Text,
) {
	if (range.empty) {
		return range;
	}

	const [doc, view] =
		viewOrDoc instanceof EditorView
			? [viewOrDoc.state.doc, viewOrDoc]
			: [viewOrDoc, null];

	const boundary = view?.moveToLineBoundary(
		EditorSelection.cursor(range.to),
		false,
		true,
	);
	const end = nextClusterBreak(doc, range.to, false);
	const [anchor, head] = rangeIsForward(range)
		? [range.from, end]
		: [end, range.from];
	const assoc = boundary?.from === end ? 1 : undefined;

	return EditorSelection.range(
		anchor,
		head,
		range.goalColumn,
		range.bidiLevel ?? undefined,
		assoc,
	);
}

export function removeText(
	view: ViewLike,
	{ yank, edit }: { yank?: boolean; edit?: boolean } = {},
) {
	const effects = [];

	yank ??= true;

	if (yank) {
		effects.push(
			yankEffect.of([
				view.state.facet(defaultYankRegister),
				view.state.selection.ranges.map((range) =>
					view.state.doc.slice(range.from, range.to),
				),
			]),
		);
	}

	if (edit) {
		effects.push(MODE_EFF.INSERT);
	}

	view.dispatch({
		effects,
		changes: view.state.selection.ranges.map((range) => ({
			from: range.from,
			to: range.to,
			insert: "",
		})),
	});

	if (!edit && view.state.selection.ranges.some((range) => range.empty)) {
		view.dispatch({
			selection: mapSel(view.state.selection, (range) =>
				internalSelToCM(range, view.state.doc),
			),
		});
	}
}

export function internalSelToCM(range: SelectionRange, doc: Text) {
	const end = nextClusterBreak(doc, range.to, true);
	const [anchor, head] = rangeIsForward(range)
		? [range.from, end]
		: [end, range.from];

	return EditorSelection.range(
		anchor,
		head,
		range.goalColumn,
		range.bidiLevel ?? undefined,
	);
}

export function cursorToLineStart(view: EditorView, mode: NonInsertMode) {
	const isNormal = mode.type === ModeType.Normal;

	withHelixSelection(view, (view) =>
		isNormal ? cursorLineStart(view) : selectLineStart(view),
	);

	view.dispatch({
		effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});
}

export function cursorToFirstNonBlank(view: EditorView, mode: NonInsertMode) {
	const isNormal = mode.type === ModeType.Normal;

	const newSelection = mapSel(view.state.selection, (range) => {
		const selection = cmSelToInternal(range, view);
		const doc = view.state.doc;

		const line = doc.lineAt(selection.head);

		const firstNonWhitespace = line.text.match(/\S/)?.index ?? 0;
		const absolutePos = line.from + firstNonWhitespace;

		const next = isNormal
			? EditorSelection.cursor(absolutePos)
			: EditorSelection.range(selection.anchor, absolutePos);

		return internalSelToCM(next, doc);
	});

	view.dispatch({
		effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
		selection: newSelection,
		scrollIntoView: true,
	});
}

function cursorToLineEndRange(
	range: SelectionRange,
	view: ViewProxy | EditorView,
	mode: ModeType,
) {
	const selection = cmSelToInternal(
		range,
		view instanceof EditorView ? view : view.original,
	);

	const line = view.state.doc.lineAt(selection.head);

	if (line.length === 0) {
		return selection;
	}

	const goal =
		mode === ModeType.Insert
			? line.to
			: nextClusterBreak(view.state.doc, line.to, false);

	return mode === ModeType.Select
		? EditorSelection.range(selection.anchor, goal, selection.goalColumn)
		: EditorSelection.cursor(goal, undefined, undefined, selection.goalColumn);
}

export function cursorToLineEnd(
	view: ViewProxy | EditorView,
	mode: NonInsertMode,
	insert?: boolean,
) {
	const select = mode.type === ModeType.Select;

	view.dispatch({
		selection: mapSel(view.state.selection, (range) => {
			const next = cursorToLineEndRange(
				range,
				view,
				insert ? ModeType.Insert : mode.type,
			);

			return insert ? next : internalSelToCM(next, view.state.doc);
		}),
		effects: insert
			? MODE_EFF.INSERT
			: select
				? MODE_EFF.SELECT
				: MODE_EFF.NORMAL,
		scrollIntoView: true,
	});

	return true;
}

function cursorByChar(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const doc = view.state.doc;
	const count = cmdCount(mode);

	return mapSel(view.state.selection, (range) => {
		let counter = count;

		const by =
			count > 1
				? () => () => {
						counter--;

						return counter > 0;
					}
				: undefined;

		const cursor = cmSelToInternal(range, view).head;

		const moved = view.moveByChar(EditorSelection.cursor(cursor), forward, by);

		return internalSelToCM(EditorSelection.cursor(moved.head), doc);
	});
}

function selectByChar(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const doc = view.state.doc;
	const count = cmdCount(mode);

	return mapSel(view.state.selection, (range) => {
		const initial = cmSelToInternal(range, view);

		let counter = count;

		const by =
			count > 1
				? () => () => {
						counter--;

						return counter > 0;
					}
				: undefined;

		const next = view.moveByChar(
			EditorSelection.cursor(initial.head),
			forward,
			by,
		);

		return internalSelToCM(
			EditorSelection.range(initial.anchor, next.head),
			doc,
		);
	});
}

function docLineStep(doc: Text, pos: number, forward: boolean): number | null {
	const line = doc.lineAt(pos);
	const targetNumber = line.number + (forward ? 1 : -1);

	if (targetNumber < 1 || targetNumber > doc.lines) {
		return null;
	}

	const target = doc.line(targetNumber);

	return target.from + Math.min(pos - line.from, target.length);
}

function selectByLine(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const doc = view.state.doc;
	const count = cmdCount(mode);

	return mapSel(view.state.selection, (range) => {
		const initial = cmSelToInternal(range, view);
		let selection = initial;

		for (let _i = 0; _i < count; _i++) {
			const moved = view.moveVertically(
				EditorSelection.cursor(
					selection.head,
					selection.assoc,
					undefined,
					selection.goalColumn,
				),
				forward,
			);

			if (moved.head === selection.head) {
				// visual movement made no progress (e.g. content whose
				// coordinates can't be measured): fall back to document-line
				// movement so navigation never gets stuck
				const fallback = docLineStep(doc, selection.head, forward);
				if (fallback == null) break;
				selection = EditorSelection.cursor(fallback);
			} else {
				selection = moved;
			}
		}

		return internalSelToCM(
			EditorSelection.range(
				initial.anchor,
				selection.head,
				selection.goalColumn,
				undefined,
				selection.assoc,
			),
			doc,
		);
	});
}

function cursorByLine(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const doc = view.state.doc;
	const count = cmdCount(mode);

	return mapSel(view.state.selection, (range) => {
		const selection = cmSelToInternal(range, view);
		let cursor = selection.head;
		let goalColumn = selection.goalColumn;
		let assoc = selection.assoc;

		for (let _i = 0; _i < count; _i++) {
			const line = doc.lineAt(cursor);
			const lineNo = line.number;

			if (forward && lineNo === doc.lines) {
				const boundary = view.moveToLineBoundary(
					EditorSelection.cursor(cursor),
					forward,
					true,
				);

				if (boundary.to === line.to) {
					break;
				}
			} else if (!forward && lineNo === 1) {
				const boundary = view.moveToLineBoundary(
					EditorSelection.cursor(cursor),
					forward,
					true,
				);

				if (boundary.from === 0) {
					break;
				}
			}

			const next = view.moveVertically(
				EditorSelection.cursor(cursor, assoc, undefined, goalColumn),
				forward,
			);

			if (next.head === cursor) {
				// visual movement made no progress (e.g. content whose
				// coordinates can't be measured): fall back to document-line
				// movement so navigation never gets stuck
				const fallback = docLineStep(doc, cursor, forward);
				if (fallback == null) break;
				cursor = fallback;
				assoc = 0;
				goalColumn = undefined;
				continue;
			}

			cursor = next.to;
			assoc = next.assoc;
			goalColumn = next.goalColumn;
		}

		return internalSelToCM(
			EditorSelection.cursor(cursor, assoc, undefined, goalColumn),
			doc,
		);
	});
}

export function moveByHalfPage(
	view: EditorView,
	mode: NonInsertMode,
	forward: boolean,
) {
	const select = mode.type === ModeType.Select;

	const next = select
		? selectByHalfPage(view, forward)
		: cursorByHalfPage(view, forward);

	if (next.eq(view.state.selection)) {
		return false;
	}

	view.dispatch({
		selection: next,
		scrollIntoView: true,
	});
}

function cursorByHalfPage(view: EditorView, forward: boolean) {
	return mapSel(view.state.selection, (range) => {
		const doc = view.state.doc;
		const selection = cmSelToInternal(range, view);

		const lineBlock = view.lineBlockAt(doc.lineAt(selection.head).from);
		const end = view.lineBlockAt(forward ? doc.length : 0);

		const height = Math.min(
			view.scrollDOM.clientHeight / 2,
			Math.abs(lineBlock.top - end.top),
		);

		if (height < 1) {
			return range;
		}

		const next = view.moveVertically(
			EditorSelection.cursor(
				selection.head,
				undefined,
				undefined,
				selection.goalColumn,
			),
			forward,
			height,
		);

		return internalSelToCM(next, doc);
	});
}

function selectByHalfPage(view: EditorView, forward: boolean) {
	return mapSel(view.state.selection, (range) => {
		const doc = view.state.doc;
		const selection = cmSelToInternal(range, view);

		const lineBlock = view.lineBlockAt(doc.lineAt(selection.head).from);
		const end = view.lineBlockAt(forward ? doc.length : 0);

		const height = Math.min(
			view.scrollDOM.clientHeight / 2,
			Math.abs(lineBlock.top - end.top),
		);

		if (height < 1) {
			return range;
		}

		const next = view.moveVertically(
			EditorSelection.cursor(
				selection.head,
				undefined,
				undefined,
				selection.goalColumn,
			),
			forward,
			height,
		);
		return internalSelToCM(
			EditorSelection.range(selection.anchor, next.head, next.goalColumn),
			doc,
		);
	});
}

function moveByLine(view: EditorView, mode: NonInsertMode, forward: boolean) {
	const select = mode.type === ModeType.Select;

	const next = select
		? selectByLine(view, mode, forward)
		: cursorByLine(view, mode, forward);

	if (view.state.selection.eq(next)) {
		return false;
	}

	view.dispatch({
		selection: next,
		effects: resetCount(mode),
		scrollIntoView: true,
	});

	return true;
}

export function moveDown(view: EditorView, mode: NonInsertMode) {
	return moveByLine(view, mode, true);
}

export function moveUp(view: EditorView, mode: NonInsertMode) {
	return moveByLine(view, mode, false);
}

export function moveLeft(view: EditorView, mode: NonInsertMode) {
	moveByChar(view, mode, false);
}

export function moveRight(view: EditorView, mode: NonInsertMode) {
	moveByChar(view, mode, true);
}

export function setFindMode(
	view: EditorView,
	status: string,
	mode: NormalLikeMode,
	metadata: { inclusive: boolean; forward: boolean },
) {
	const effect = modeEffect.of({
		type: mode.type,
		minor: MinorMode.Normal,
		count: mode.count,
		expecting: {
			minor: status,
			callback: findText,
			metadata,
		},
	});

	view.dispatch({ effects: effect });
}

function findText(
	view: EditorView,
	text: string,
	{
		inclusive,
		forward,
	}: {
		inclusive: boolean;
		forward: boolean;
	},
) {
	const mode = view.state.field(modeField);
	const select = mode.type === ModeType.Select;
	const resetEffect = select ? MODE_EFF.SELECT : MODE_EFF.NORMAL;
	const count = mode.type === ModeType.Insert ? 1 : cmdCount(mode);

	const newSelection = mapSel(view.state.selection, (range) => {
		const selection = cmSelToInternal(range, view);
		const doc = view.state.doc;

		const start = selection.head;

		const docString = doc.sliceString(0);

		let rawIndex = start;

		for (let _i = 0; _i < count; _i++) {
			if (!forward && rawIndex === 0) {
				rawIndex = -1;
				break;
			}

			rawIndex = forward
				? docString.indexOf(text, rawIndex + 1)
				: docString.lastIndexOf(text, rawIndex - 1);

			if (rawIndex < 0) {
				break;
			}
		}

		if (rawIndex === -1) {
			return range;
		}

		const index = inclusive ? rawIndex : forward ? rawIndex - 1 : rawIndex + 1;

		const next = select
			? EditorSelection.range(selection.anchor, index)
			: EditorSelection.range(selection.head, index);

		return internalSelToCM(next, doc);
	});

	view.dispatch({
		effects: resetEffect,
		selection: newSelection,
	});
}

export function moveToSibling(view: EditorView, forward: boolean) {
	const tree = syntaxTree(view.state);

	const selection = view.state.selection.main;
	let stack = tree.resolveStack(selection.from, 1);

	let sibling: SyntaxNode | null = null;

	while (true) {
		const node = stack.node;

		if (node && node.from <= selection.from && node.to >= selection.to) {
			sibling = forward ? node?.nextSibling : node?.prevSibling;

			if (sibling) {
				break;
			}
		}

		if (stack.next) {
			stack = stack.next;
		} else {
			break;
		}
	}

	if (!sibling) {
		view.dispatch({
			selection: EditorSelection.range(0, view.state.doc.length),
			scrollIntoView: true,
		});

		return;
	}

	view.dispatch({
		selection: EditorSelection.range(sibling.from, sibling.to),
		scrollIntoView: true,
	});
}

const PAIRS: Record<string, [string, string, boolean]> = {
	"(": ["(", ")", true],
	")": ["(", ")", false],
	"{": ["{", "}", true],
	"}": ["{", "}", false],
	"[": ["[", "]", true],
	"]": ["[", "]", false],
	"<": ["<", ">", true],
	">": ["<", ">", false],
};

const MATCHEABLE = new Set([...Object.keys(PAIRS), '"', "'"]);
const MATCHEABLESTARTS = ["(", "{", "["];
const MATCHEABLEENDS = [")", "}", "]"];
const MATCHEABLEDUOS = ['"', "'"];

export function matchInBrackets(view: EditorView, inclusive: boolean) {
	const doc = view.state.doc.toString();
	const newRanges = [];

	for (let seli = 0; seli < view.state.selection.ranges.length; seli++) {
		const pos = view.state.selection.ranges[seli].from;
		let startChar = "";
		let endChar = "";
		let startPos = 0;
		let endPos = 0;
		let depth = 0;

		//find closest opening braket or quote in backward direction
		for (let i = pos - 1; i >= 0; i--) {
			if (MATCHEABLEENDS.includes(doc[i])) {
				depth++;
			}
			if (
				MATCHEABLESTARTS.includes(doc[i]) ||
				MATCHEABLEDUOS.includes(doc[i])
			) {
				if (depth === 0) {
					startPos = i + 1;
					startChar = doc[i];
					break;
				} else if (MATCHEABLESTARTS.includes(doc[i])) {
					depth--;
				}
			}
		}
		depth = 0;

		//find closest closing braket or quote in forward direction
		for (let i = pos; i < doc.length; i++) {
			if (MATCHEABLESTARTS.includes(doc[i])) {
				depth++;
			}
			if (MATCHEABLEENDS.includes(doc[i]) || MATCHEABLEDUOS.includes(doc[i])) {
				if (depth === 0) {
					endPos = i;
					endChar = doc[i];
					break;
				} else if (MATCHEABLEENDS.includes(doc[i])) {
					depth--;
				}
			}
		}

		if (endChar != "" && startChar != "") {
			let selectFrom = -1;
			let selectTo = -1;

			if (pos - startPos > endPos - pos) {
				// end character wins

				selectTo = endPos;
				let searchChar = endChar;
				if (PAIRS[endChar]) {
					searchChar = PAIRS[endChar][0];
				}

				if (endChar == searchChar) {
					// quotes, simple search
					for (let i = endPos - 1; i >= 0; i--) {
						{
							if (doc[i] === searchChar) {
								selectFrom = i + 1;
								break;
							}
						}
					}
				} else {
					// brakets
					for (let i = endPos - 1; i >= 0; i--) {
						if (MATCHEABLEENDS.includes(doc[i])) {
							depth++;
						}
						if (MATCHEABLESTARTS.includes(doc[i])) {
							if (depth === 0) {
								if (doc[i] === searchChar) {
									selectFrom = i + 1;
									break;
								}
							} else {
								depth--;
							}
						}
					}
				}
			} else {
				// start character wins
				selectFrom = startPos;
				let searchChar = startChar;
				if (PAIRS[startChar]) {
					searchChar = PAIRS[startChar][1];
				}

				if (startChar == searchChar) {
					// quotes, simple search
					for (let i = startPos; i < doc.length; i++) {
						{
							if (doc[i] === searchChar) {
								selectTo = i;
								break;
							}
						}
					}
				} else {
					// brakets
					for (let i = startPos; i < doc.length; i++) {
						if (MATCHEABLESTARTS.includes(doc[i])) {
							depth++;
						}
						if (MATCHEABLEENDS.includes(doc[i])) {
							if (depth === 0 && doc[i] == searchChar) {
								selectTo = i;
								break;
							} else {
								depth--;
							}
						}
					}
				}
			}

			if (selectTo !== -1 && selectFrom !== -1) {
				if (inclusive) {
					if (selectTo < doc.length) {
						selectTo++;
					}
					if (selectFrom > 0) {
						selectFrom--;
					}
				}
				newRanges.push(EditorSelection.range(selectFrom, selectTo));
			}
		}
		if (newRanges.length > 0) {
			view.dispatch({
				selection: EditorSelection.create(
					newRanges,
					view.state.selection.mainIndex,
				),
			});
		}
	}
	view.dispatch({
		effects:
			view.state.field(modeField).type === ModeType.Normal
				? MODE_EFF.NORMAL
				: MODE_EFF.SELECT,
	});
}

export function matchBracket(view: EditorView) {
	return view.state.selection.ranges.map((range) => {
		const internal = cmSelToInternal(range, view);
		const collapsed = internalSelToCM(
			EditorSelection.range(internal.head, internal.head),
			view.state.doc,
		);

		const char = view.state.doc.sliceString(collapsed.from, collapsed.to);

		if (!MATCHEABLE.has(char)) {
			// TODO: find surrounding pair

			return null;
		}

		const open = PAIRS[char]?.[2] ?? false;
		const match = matchBrackets(
			view.state,
			collapsed.head + (open ? 0 : 1),
			open ? 1 : -1,
		);

		if (match) {
			return match.end;
		}
	});
}

export function surround(view: EditorView, char: string) {
	const pair = PAIRS[char];

	const open = pair?.[0] ?? char;
	const close = pair?.[1] ?? char;
	const offset = open.length + close.length;

	const tr = view.state.changeByRange((range) => {
		const [anchor, head] =
			rangeIsForward(range) || range.empty
				? [range.anchor, range.head + offset]
				: [range.anchor + offset, range.head];

		return {
			range: EditorSelection.range(anchor, head),
			changes: [
				{
					from: range.to,
					insert: close,
				},
				{
					from: range.from,
					insert: open,
				},
			],
		};
	});

	view.dispatch(tr, { effects: MODE_EFF.NORMAL });
}

function selectParagraph(view: EditorView) {
	const mode = view.state.field(modeField);
	const state = view.state;

	const newRanges = [];
	for (let seli = 0; seli < view.state.selection.ranges.length; seli++) {
		const lineNum = state.doc.lineAt(
			view.state.selection.ranges[seli].from,
		).number;
		const prev = findEmptyLine(state, lineNum, false);
		const next = findEmptyLine(state, lineNum, true);

		let startPos = 0;
		let endPos = state.doc.length;
		if (prev) {
			startPos = prev.to + 1;
		}
		if (next) {
			endPos = next.to;
		}

		newRanges.push(EditorSelection.range(startPos, endPos));
	}
	if (newRanges.length > 0) {
		view.dispatch({
			selection: EditorSelection.create(
				newRanges,
				view.state.selection.mainIndex,
			),
		});
	}
	view.dispatch({
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});
	return;
}
function selectWord(view: EditorView) {
	const mode = view.state.field(modeField);
	const state = view.state;

	const newRanges = [];
	for (let seli = 0; seli < state.selection.ranges.length; seli++) {
		const range = state.selection.ranges[seli];
		const word = state.wordAt(range.from);

		let startPos = range.from;
		let endPos = range.to;

		if (word) {
			startPos = word.from;
			endPos = word.to;
		}

		newRanges.push(EditorSelection.range(startPos, endPos));
	}

	if (newRanges.length > 0) {
		view.dispatch({
			selection: EditorSelection.create(newRanges, state.selection.mainIndex),
		});
	}

	view.dispatch({
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});

	return;
}
// selects helix WORD, which just surrounds both sides till whitespace
function selectWORD(view: EditorView) {
	const mode = view.state.field(modeField);
	const state = view.state;

	const newRanges = [];
	for (let seli = 0; seli < state.selection.ranges.length; seli++) {
		const range = state.selection.ranges[seli];

		let startPos = range.from;
		let endPos = range.to;

		const line = state.doc.lineAt(range.from);
		const offset = range.from - line.from;

		if (offset < line.length && !/\s/.test(line.text[offset])) {
			let startOffset = offset;
			let endOffset = offset;

			while (startOffset > 0 && !/\s/.test(line.text[startOffset - 1])) {
				startOffset--;
			}

			while (endOffset < line.length && !/\s/.test(line.text[endOffset])) {
				endOffset++;
			}

			startPos = line.from + startOffset;
			endPos = line.from + endOffset;
		}

		newRanges.push(EditorSelection.range(startPos, endPos));
	}

	if (newRanges.length > 0) {
		view.dispatch({
			selection: EditorSelection.create(newRanges, state.selection.mainIndex),
		});
	}

	view.dispatch({
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});

	return;
}
export function extendToDelimiters(
	view: EditorView,
	char: string,
	inclusive: boolean,
) {
	const mode = view.state.field(modeField);
	const pair = PAIRS[char];

	switch (char) {
		case "m":
			matchInBrackets(view, inclusive);
			return;
		case "p":
			selectParagraph(view);
			return;
		case "w":
			selectWord(view);
			return;
		case "W":
			selectWORD(view);
			return;
		case "f":
		case "t":
		case "c":
		case "a":
			selectSyntaxObject(view, char, inclusive);
			return;
	}

	const open = pair?.[0] ?? char;
	const close = pair?.[1] ?? char;

	const query = new SearchQuery({
		search: `${escape(open)}|${escape(close)}`,
		regexp: true,
	});

	const ranges = view.state.selection.ranges.map((range) => {
		const cursor = query.getCursor(view.state, range.head);

		let dir: 1 | -1 = 1;
		let next = cursor.next();

		if (next.done) {
			return range;
		}

		if (
			open !== close &&
			view.state.sliceDoc(next.value.from, next.value.to) === open
		) {
			const cursor = query.getCursor(view.state, 0, range.head);

			let nextOpen: ReturnType<(typeof cursor)["next"]> | undefined;

			while (true) {
				const next = cursor.next();

				if (next.done) {
					break;
				}

				nextOpen = {
					done: false,
					value: next.value,
				};
			}

			if (
				!nextOpen ||
				nextOpen?.done ||
				view.state.sliceDoc(nextOpen.value.from, nextOpen.value.to) === close
			) {
				return range;
			}

			dir = -1;
			next = nextOpen;
		}

		// FIXME: does not handle quotes, etc. b/c relies on syntax
		const match = matchBrackets(
			view.state,
			dir > 0 ? next.value.to : next.value.from,
			-dir as 1 | -1,
		);

		if (!match?.end) {
			return range;
		}

		let [start, end] =
			dir > 0 ? [match.end, next.value] : [next.value, match.end];

		if (!inclusive) {
			const startTo = nextClusterBreak(view.state.doc, start.to, true);
			start = { from: start.to, to: startTo };

			const endFrom = nextClusterBreak(view.state.doc, end.from, false);
			end = { from: endFrom, to: end.from };
		}

		const [anchor, head] =
			rangeIsForward(range) || rangeIsAtomic(range, view.state.doc)
				? [start.from, end.to]
				: [end.to, start.from];

		return EditorSelection.range(anchor, head);
	});

	view.dispatch({
		selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});
}

type DelimRange = { from: number; to: number };
type SurroundPair = { open: DelimRange; close: DelimRange };

function scanBracketPair(
	doc: string,
	pos: number,
	open: string,
	close: string,
): SurroundPair | null {
	let depth = 0;
	let openPos = -1;
	for (let i = pos - 1; i >= 0; i--) {
		const ch = doc[i];
		if (ch === close) {
			depth++;
		} else if (ch === open) {
			if (depth === 0) {
				openPos = i;
				break;
			}
			depth--;
		}
	}
	if (openPos === -1) return null;

	depth = 0;
	let closePos = -1;
	for (let i = pos; i < doc.length; i++) {
		const ch = doc[i];
		if (ch === open) {
			depth++;
		} else if (ch === close) {
			if (depth === 0) {
				closePos = i;
				break;
			}
			depth--;
		}
	}
	if (closePos === -1) return null;

	return {
		open: { from: openPos, to: openPos + 1 },
		close: { from: closePos, to: closePos + 1 },
	};
}

function scanQuotePair(
	doc: string,
	pos: number,
	quote: string,
): SurroundPair | null {
	let openPos = -1;
	for (let i = pos - 1; i >= 0; i--) {
		if (doc[i] === quote) {
			openPos = i;
			break;
		}
	}
	if (openPos === -1) return null;

	let closePos = -1;
	for (let i = pos; i < doc.length; i++) {
		if (doc[i] === quote) {
			closePos = i;
			break;
		}
	}
	if (closePos === -1) return null;

	return {
		open: { from: openPos, to: openPos + 1 },
		close: { from: closePos, to: closePos + 1 },
	};
}

function locateSurroundPair(
	doc: string,
	pos: number,
	char: string,
): SurroundPair | null {
	if (char === "m") {
		// closest surrounding pair of any kind: pick the innermost candidate
		const candidates: SurroundPair[] = [];
		for (const open of MATCHEABLESTARTS) {
			const close = PAIRS[open][1];
			const found = scanBracketPair(doc, pos, open, close);
			if (found) candidates.push(found);
		}
		for (const quote of MATCHEABLEDUOS) {
			const found = scanQuotePair(doc, pos, quote);
			if (found) candidates.push(found);
		}
		if (candidates.length === 0) return null;
		return candidates.reduce((best, cand) =>
			cand.open.from > best.open.from ||
			(cand.open.from === best.open.from && cand.close.to < best.close.to)
				? cand
				: best,
		);
	}

	const pair = PAIRS[char];
	if (pair && pair[0] !== pair[1]) {
		return scanBracketPair(doc, pos, pair[0], pair[1]);
	}
	return scanQuotePair(doc, pos, char);
}

function dispatchSurroundChanges(
	view: EditorView,
	build: (
		found: SurroundPair,
	) => { from: number; to: number; insert?: string }[],
	char: string,
) {
	const mode = view.state.field(modeField);
	const doc = view.state.doc.toString();

	const changes: { from: number; to: number; insert?: string }[] = [];
	const seen = new Set<string>();
	for (const range of view.state.selection.ranges) {
		const found = locateSurroundPair(doc, range.from, char);
		if (found == null) continue;
		for (const change of build(found)) {
			const key = `${change.from}-${change.to}`;
			if (seen.has(key)) continue;
			seen.add(key);
			changes.push(change);
		}
	}

	view.dispatch({
		changes,
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
	});
}

export function surroundDelete(view: EditorView, char: string) {
	dispatchSurroundChanges(
		view,
		(found) => [
			{ from: found.open.from, to: found.open.to },
			{ from: found.close.from, to: found.close.to },
		],
		char,
	);
}

export function surroundReplace(view: EditorView, to: string, from: string) {
	const pair = PAIRS[to];
	const newOpen = pair?.[0] ?? to;
	const newClose = pair?.[1] ?? to;

	dispatchSurroundChanges(
		view,
		(found) => [
			{ from: found.open.from, to: found.open.to, insert: newOpen },
			{ from: found.close.from, to: found.close.to, insert: newClose },
		],
		from,
	);
}

const SYNTAX_OBJECT_RES: Record<string, RegExp> = {
	f: /Function|Method|Closure|Lambda|Arrow|FuncDecl/,
	t: /Class|Struct|Enum|Interface|Trait|Impl|TypeItem|TypeAlias|TypeDefinition|TypeDeclaration/,
	c: /Comment/,
};

function locateArgument(
	state: EditorState,
	pos: number,
	around: boolean,
): DelimRange | null {
	const tree = syntaxTree(state);
	let node: SyntaxNode | null = tree.resolveInner(pos, 1);
	while (
		node &&
		!/Arg(?:List|ument|s)|Param(?:List|eter|s)?\b/.test(node.name)
	) {
		node = node.parent;
	}
	if (node == null) return null;

	const commas: number[] = [];
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.name === ",") commas.push(child.from);
	}

	let innerFrom = node.from;
	let innerTo = node.to;
	if (/[([{<]/.test(state.doc.sliceString(node.from, node.from + 1))) {
		innerFrom = node.from + 1;
	}
	if (/[)\]}>]/.test(state.doc.sliceString(node.to - 1, node.to))) {
		innerTo = node.to - 1;
	}

	const starts = [innerFrom, ...commas.map((comma) => comma + 1)];
	const ends = [...commas, innerTo];

	let idx = starts.length - 1;
	for (let i = 0; i < starts.length; i++) {
		if (pos >= starts[i] && pos <= ends[i]) {
			idx = i;
			break;
		}
	}

	let from = starts[idx];
	let to = ends[idx];

	if (around) {
		if (idx < commas.length) {
			// include the following comma
			to = commas[idx] + 1;
		} else if (commas.length > 0) {
			// last argument: include the preceding comma
			from = commas[idx - 1];
		}
	} else {
		const text = state.doc.sliceString(from, to);
		from += text.length - text.trimStart().length;
		to -= text.length - text.trimEnd().length;
	}

	return from <= to ? { from, to } : null;
}

export function selectSyntaxObject(
	view: EditorView,
	char: "f" | "t" | "c" | "a",
	around: boolean,
) {
	const mode = view.state.field(modeField);
	const state = view.state;
	const tree = syntaxTree(state);

	const newRanges = state.selection.ranges.map((range) => {
		let result: DelimRange | null = null;

		if (char === "a") {
			result = locateArgument(state, range.from, around);
		} else {
			const re = SYNTAX_OBJECT_RES[char];
			let node: SyntaxNode | null = tree.resolveInner(range.from, 1);
			// skip container nodes like ClassBody so the walk reaches the
			// full declaration (its body is still used for "inside")
			while (node && (!re.test(node.name) || /Body$/.test(node.name))) {
				node = node.parent;
			}
			if (node) {
				if (around || char === "c") {
					result = { from: node.from, to: node.to };
				} else {
					let body: SyntaxNode | null = null;
					for (let child = node.firstChild; child; child = child.nextSibling) {
						if (/Body|Block/.test(child.name)) body = child;
					}
					if (body) {
						let from = body.from;
						let to = body.to;
						if (
							state.doc.sliceString(from, from + 1) === "{" &&
							state.doc.sliceString(to - 1, to) === "}"
						) {
							from++;
							to--;
						}
						result = { from, to };
					} else {
						result = { from: node.from, to: node.to };
					}
				}
			}
		}

		return result ? EditorSelection.range(result.from, result.to) : range;
	});

	view.dispatch({
		selection: EditorSelection.create(newRanges, state.selection.mainIndex),
		effects: mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
		scrollIntoView: true,
	});
}

export function replaceWithChar(_: EditorView, char: string, view: ViewLike) {
	const selection = view.state.selection.main;
	const selected = view.state.doc.sliceString(selection.from, selection.to);

	let len = 0;
	let offset = 0;

	while (true) {
		const next = findClusterBreak(selected, offset, true);

		if (next === offset) {
			break;
		}

		offset = next;
		len++;
	}

	view.dispatch({
		changes: {
			from: selection.from,
			to: selection.to,
			insert: char.repeat(len),
		},
		effects: MODE_EFF.NORMAL,
	});
}

export function changeCase(view: ViewLike, upper?: boolean) {
	view.dispatch(
		view.state.changeByRange((range) => {
			const selected = view.state.doc.sliceString(range.from, range.to);

			let insert;

			if (upper == null) {
				insert = [...selected]
					.map((char) => {
						const next = char.toUpperCase();

						return next === char ? char.toLowerCase() : next;
					})
					.join("");
			} else if (upper) {
				insert = selected.toUpperCase();
			} else {
				insert = selected.toLowerCase();
			}

			return {
				range,
				changes: {
					from: range.from,
					to: range.to,
					insert,
				},
			};
		}),
	);
}

export function yanksForSelection(
	selection: EditorSelection,
	yank: Array<string | Text>,
) {
	if (selection.ranges.length === yank.length) {
		return yank;
	}

	if (selection.ranges.length < yank.length) {
		return yank.slice(0, selection.ranges.length);
	}

	const last = yank.at(-1) ?? "";

	const copy = [...yank];

	for (let i = yank.length; i < selection.ranges.length; i++) {
		copy[i] = last;
	}

	return copy;
}
export function yank(view: EditorView, mode: NonInsertMode, register?: string) {
	const { selection } = view.state;

	register ??= mode.register ?? view.state.facet(defaultYankRegister);

	view.dispatch({
		effects: [
			yankEffect.of([
				register,
				selection.ranges.map((range) =>
					view.state.doc.slice(range.from, range.to),
				),
			]),
			MODE_EFF.NORMAL,
		],
	});

	const total = selection.ranges.length;

	return `yanked ${
		total === 1 ? "1 selection" : `${total} selections`
	} to register ${register}`;
}

export function paste(
	view: ViewLike,
	yanked: Array<string | Text> | undefined,
	before: boolean,
	count: number,
	{ reset = true, select = true } = {},
) {
	const { selection } = view.state;

	yanked ??= [""];

	const yanks = yanksForSelection(selection, yanked);

	const specs = yanks.map((yank, i) => ({
		from: before ? selection.ranges[i].from : selection.ranges[i].to,
		insert: yank.toString().repeat(count),
	}));

	const { ranges } = yanks.reduce(
		(acc, yank, i) => {
			const length = yank.length;
			const range = selection.ranges[i];
			const anchor = (before ? range.from : range.to) + acc.offset;

			acc.ranges.push(
				select
					? EditorSelection.range(anchor, anchor + length)
					: EditorSelection.cursor(anchor + length),
			);
			acc.offset += length;

			return acc;
		},
		{
			ranges: [] as SelectionRange[],
			offset: 0,
		},
	);

	const change = view.state.changes(specs);

	view.dispatch(
		{ changes: change },
		{
			selection: EditorSelection.create(ranges, selection.mainIndex),
			sequential: true,
		},
		reset ? { effects: MODE_EFF.NORMAL } : {},
	);
}

export function changeNumber(view: ViewLike, increase: boolean) {
	const re = /-?\d+/;

	view.dispatch(
		view.state.changeByRange((range) => {
			const str = view.state.doc.sliceString(range.from, range.to);

			if (!re.test(str)) {
				return {
					range,
				};
			}

			const parsed = Number(str);
			const insert = String(parsed + (increase ? 1 : -1));

			return {
				range:
					insert.length === str.length
						? range
						: EditorSelection.range(range.from, range.from + insert.length),
				changes: {
					from: range.from,
					to: range.to,
					insert,
				},
			};
		}),
	);
}

/// Joins the lines covered by every selection (helix J / Alt-J). Each
/// selection spanning one line joins it with the next; spanning several
/// joins them all. When selectSpaces is set the inserted spaces become
/// the new selections.
export function joinLines(view: ViewLike, selectSpaces: boolean) {
	const { state } = view;
	const { doc } = state;

	// line numbers whose trailing newline collapses into a single space
	const joinAt = new Set<number>();
	for (const range of state.selection.ranges) {
		const startLine = doc.lineAt(range.from);
		const endLine = doc.lineAt(range.to);
		if (endLine.number === startLine.number) {
			if (startLine.number < doc.lines) {
				joinAt.add(startLine.number);
			}
		} else {
			for (let n = startLine.number; n < endLine.number; n++) {
				joinAt.add(n);
			}
		}
	}
	if (joinAt.size === 0) {
		return;
	}

	const specs = [...joinAt]
		.sort((a, b) => a - b)
		.map((n) => {
			const line = doc.line(n);
			const next = doc.line(n + 1);
			const whitespace = next.text.match(/^\s*/)?.[0].length ?? 0;
			return { from: line.to, to: next.from + whitespace, insert: " " };
		});
	const changes = state.changes(specs);

	let selection;
	if (selectSpaces) {
		const ranges: SelectionRange[] = [];
		changes.iterChanges((_fromA, _toA, fromB, toB) => {
			ranges.push(EditorSelection.range(fromB, toB));
		});
		selection = EditorSelection.create(ranges, ranges.length - 1);
	} else {
		selection = state.selection.map(changes);
	}

	view.dispatch({ changes, selection });
}

export function openLine(view: ViewProxy, below: boolean) {
	const changes = view.state.changeByRange((range) => {
		const selection = cmSelToInternal(range, view.original);
		let from: number;
		let cursor: number;
		let insertText: string;

		if (below) {
			const line = view.state.doc.lineAt(selection.to);
			const indent = line.text.match(/^\s*/)?.[0] || "";

			from = line.to;
			insertText = view.state.lineBreak + indent;
			cursor = from + insertText.length;
		} else {
			const line = view.state.doc.lineAt(selection.from);
			const indent = line.text.match(/^\s*/)?.[0] || "";

			from = line.from;
			insertText = indent + view.state.lineBreak;
			cursor = from + indent.length;
		}

		return {
			changes: { from, insert: insertText },
			range: EditorSelection.cursor(cursor),
		};
	});

	view.dispatch({ ...changes, effects: MODE_EFF.INSERT });
}

export const countCommands = Object.fromEntries(
	Array.from({ length: 10 }, (_, count) => [
		String(count),
		(view: EditorView, mode: NonInsertMode) => {
			const next = mode.count != null ? mode.count * 10 + count : count;

			if (next === 0) {
				return;
			}

			view.dispatch({
				effects: modeEffect.of({ ...mode, count: next }),
			});
		},
	]),
);

export function insertLine(view: ViewLike, below: boolean) {
	const mode = view.state.field(modeField);

	const count = mode.type === ModeType.Insert ? 1 : cmdCount(mode);
	const select = mode.type === ModeType.Select;
	const insert = view.state.lineBreak.repeat(count);

	const changes = view.state.changeByRange((range) => {
		const line = view.state.doc.lineAt(below ? range.to : range.from);
		if (below) {
			return {
				changes: { from: line.to, insert },
				range,
			};
		}
		return {
			changes: { from: line.from, insert },
			range: EditorSelection.range(
				range.anchor + insert.length,
				range.head + insert.length,
			),
		};
	});

	const resetEffect = select ? MODE_EFF.SELECT : MODE_EFF.NORMAL;

	view.dispatch({ ...changes, effects: resetEffect });
}

export function rotateSelectionContents(view: ViewLike, forward: boolean) {
	const sel = view.state.selection;
	if (sel.ranges.length < 2) return;

	const texts = sel.ranges.map((range) =>
		view.state.doc.sliceString(range.from, range.to),
	);
	const n = texts.length;
	const rotated = forward
		? [texts[n - 1], ...texts.slice(0, n - 1)]
		: [...texts.slice(1), texts[0]];

	const changes = sel.ranges.map((range, i) => ({
		from: range.from,
		to: range.to,
		insert: rotated[i],
	}));

	// keep each selection over its (new) contents
	let delta = 0;
	const newRanges = sel.ranges.map((range, i) => {
		const from = range.from + delta;
		const to = from + rotated[i].length;
		delta += rotated[i].length - (range.to - range.from);
		return EditorSelection.range(from, to);
	});

	view.dispatch({
		changes,
		selection: EditorSelection.create(newRanges, sel.mainIndex),
	});
}

export function alignSelections(view: ViewLike) {
	const { state } = view;
	const sel = state.selection;
	if (sel.ranges.length < 2) return;

	let maxCol = 0;
	const cols = sel.ranges.map((range) => {
		const line = state.doc.lineAt(range.from);
		const col = countColumn(line.text, state.tabSize, range.from - line.from);
		maxCol = Math.max(maxCol, col);
		return col;
	});

	const changes = sel.ranges.flatMap((range, i) =>
		cols[i] < maxCol
			? [{ from: range.from, insert: " ".repeat(maxCol - cols[i]) }]
			: [],
	);
	if (changes.length === 0) return;

	const changeSet = state.changes(changes);
	view.dispatch({
		changes: changeSet,
		selection: EditorSelection.create(
			sel.ranges.map((range) =>
				EditorSelection.range(
					changeSet.mapPos(range.anchor, 1),
					changeSet.mapPos(range.head, 1),
				),
			),
			sel.mainIndex,
		),
	});
}

function coveringNode(state: EditorState, range: SelectionRange) {
	let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, 1);
	while (node && !(node.from <= range.from && node.to >= range.to)) {
		node = node.parent;
	}
	return node;
}

// select all siblings of the covering node, or all of its children
export function selectSyntaxFamily(view: EditorView, children: boolean) {
	const ranges: SelectionRange[] = [];

	for (const range of view.state.selection.ranges) {
		let node = coveringNode(view.state, range);
		if (node && !children) {
			node = node.parent;
		}
		if (node == null) continue;

		for (let child = node.firstChild; child; child = child.nextSibling) {
			// skip punctuation tokens like "(" and ","
			if (!/\w/.test(child.name)) continue;
			ranges.push(EditorSelection.range(child.from, child.to));
		}
	}

	if (ranges.length === 0) return;

	view.dispatch({
		selection: EditorSelection.create(ranges, 0),
		scrollIntoView: true,
	});
}

export function moveParentNodeBoundary(
	view: EditorView,
	mode: NonInsertMode,
	end: boolean,
) {
	const isNormal = mode.type === ModeType.Normal;

	const newSel = mapSel(view.state.selection, (range) => {
		let node = coveringNode(view.state, range)?.parent;
		// if already at the boundary, go further up
		while (node && (end ? node.to <= range.to : node.from >= range.from)) {
			node = node.parent;
		}
		if (node == null) return range;

		const target = end ? node.to : node.from;

		return internalSelToCM(
			isNormal
				? EditorSelection.cursor(target)
				: EditorSelection.range(range.anchor, target),
			view.state.doc,
		);
	});

	view.dispatch({
		selection: newSel,
		scrollIntoView: true,
	});
}

export function rotateSelection(view: EditorView, forward: boolean) {
	const { selection } = view.state;

	if (selection.ranges.length === 1) {
		return true;
	}

	const mainIndex =
		(selection.mainIndex + (forward ? 1 : -1)) % selection.ranges.length;

	view.dispatch({
		selection: EditorSelection.create(
			selection.ranges,
			mainIndex + (mainIndex < 0 ? selection.ranges.length : 0),
		),
	});
}

export function cmdCount(mode: NonInsertMode) {
	return mode.count ?? 1;
}

export function resetCount(mode: NonInsertMode) {
	const { count: _count, ...rest } = mode;

	return modeEffect.of(rest);
}

export function resetCountAndRegister(mode: NonInsertMode) {
	const { count: _count, register: _register, ...rest } = mode;

	return modeEffect.of(rest);
}

export function rangeIsForward(range: SelectionRange) {
	return range.head > range.from;
}

export function rangeIsAtomic(range: SelectionRange, doc: Text) {
	const len = range.to - range.from;

	if (len <= 1) {
		return true;
		// FIXME: this is not quite correct, it is not aligned with `findClusterBreak()`
	} else if (len === 2) {
		const charCode = doc.sliceString(range.from, range.to).charCodeAt(0);

		return charCode >= 0xd800 && charCode <= 0xdfff;
	} else {
		return false;
	}
}

export function cloneRange(
	range: SelectionRange,
	override: Partial<SelectionRange>,
) {
	return EditorSelection.range(
		override.anchor ?? range.anchor,
		override.head ?? range.head,
		override.goalColumn ?? range.goalColumn,
		override.bidiLevel ?? range.bidiLevel ?? undefined,
	);
}

export function nextClusterBreak(doc: Text, pos: number, forward: boolean) {
	if (pos === (forward ? doc.length : 0)) {
		return pos;
	}

	const line = doc.lineAt(pos);

	// this assumes non-crazy line-breaks
	if (forward && line.to === pos) {
		return pos + 1;
	} else if (!forward && line.from === pos) {
		return pos - 1;
	}

	return findClusterBreak(line.text, pos - line.from, forward) + line.from;
}

export function findEmptyLine(
	state: EditorState,
	startLine: number,
	forward: boolean,
) {
	if (forward) {
		for (let n = startLine; n <= state.doc.lines; n++) {
			const line = state.doc.line(n);
			if (line.length === 0) {
				return line;
			}
		}
	} else {
		for (let n = startLine; n >= 1; n--) {
			const line = state.doc.line(n);
			if (line.length === 0) {
				return line;
			}
		}
	}
	return null;
}

export function mapSel(
	selection: EditorSelection,
	mapper: (range: SelectionRange) => SelectionRange,
) {
	return EditorSelection.create(
		selection.ranges.map(mapper),
		selection.mainIndex,
	);
}

function escape(source: string) {
	return (RegExp as any).escape(source) as string;
}
