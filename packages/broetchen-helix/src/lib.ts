/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org.
 * Modified by Julian Bauer in 2026.
 */
import {
	cursorCharLeft,
	cursorCharRight,
	cursorDocStart,
	deleteCharBackward,
	deleteCharForward,
	indentLess,
	indentMore,
	insertNewlineKeepIndent,
	selectAll,
	selectDocStart,
	selectParentSyntax,
	toggleComment,
} from "@codemirror/commands";
import {
	foldable,
	foldAll,
	foldCode,
	foldedRanges,
	foldEffect,
	foldService,
	toggleFold,
	unfoldAll,
	unfoldCode,
} from "@codemirror/language";
import {
	CharCategory,
	EditorSelection,
	EditorState,
	type Extension,
	Facet,
	Prec,
	countColumn,
	findColumn,
	type Range,
	type SelectionRange,
	type StateEffect,
	type Text,
	Transaction,
	type TransactionSpec,
} from "@codemirror/state";
import {
	Decoration,
	Direction,
	EditorView,
	type KeyBinding,
	RectangleMarker,
	ViewPlugin,
	drawSelection,
	getPanel,
	keymap,
	layer,
	showPanel,
	type Command,
} from "@codemirror/view";
import { SearchQuery } from "@codemirror/search";

import {
	MinorMode,
	type ModeState,
	ModeType,
	type NonInsertMode,
	type NormalLikeMode,
	SearchMode,
} from "./entities";

import {
	type History,
	expandSyntaxHistory,
	historyEffect,
	historyField,
	lastModifiedField,
	modeEffect,
	modeField,
	overwriteMode,
	readRegister,
	registersField,
	registersHistoryField,
	resetMode,
	sameMode,
	sameModeState,
	syntaxHistoryEffect,
	syntaxHistoryField,
	themeCompartment,
	themeEffect,
	themeField,
	undoSyntaxHistory,
	yankEffect,
	readSyncRegister,
	defaultYankRegister,
	clipboardTextReader,
} from "./state";
import { CommandPanel, panelStyles, panelTheme, statusPanel } from "./panels";
import {
	MODE_EFF,
	type ViewLike,
	type ViewProxy,
	rangeIsAtomic,
	changeCase,
	cmSelToInternal,
	cmdCount,
	countCommands,
	cursorToLineEnd,
	joinLines,
	cursorToLineStart,
	cursorToFirstNonBlank,
	insertLine,
	openLine,
	internalSelToCM,
	matchBracket,
	moveByHalfPage,
	moveDown,
	moveLeft,
	moveRight,
	moveToSibling,
	moveUp,
	paste,
	removeText,
	replaceWithChar,
	resetCount,
	setFindMode,
	surround,
	surroundDelete,
	surroundReplace,
	withHelixSelection,
	mapSel,
	rotateSelection,
	rotateSelectionContents,
	alignSelections,
	selectSyntaxFamily,
	moveParentNodeBoundary,
	changeNumber,
	yanksForSelection,
	yank,
	extendToDelimiters,
	nextClusterBreak,
	rangeIsForward,
	resetCountAndRegister,
} from "./commands";
import { backwardsSearch } from "./search";

/**
 * @internal
 */
declare global {
	// @ts-ignore
	var process: {
		env: any;
	};
}

function startSearch(view: EditorView, mode: SearchMode) {
	const initialScroll = view.scrollSnapshot();
	const initialSelection = view.state.selection;

	let input = "";
	let query: SearchQuery | null = null;

	function reset() {
		view.dispatch({
			selection: initialSelection,
		});

		resetScroll(view, initialScroll);
	}

	return {
		// FIXME: this is not correct. We should join the contents of the register here
		// and keep the multi-selection in case somebody pastes from '/'
		init: view.state.field(registersField)["/"]?.toString() ?? "",
		onInput(input_: string) {
			if (input !== input_) {
				input = input_;
				query = searchQuery(input);
			} else {
				return;
			}

			if (
				!query?.valid &&
				mode !== SearchMode.Selection &&
				mode !== SearchMode.Keep &&
				mode !== SearchMode.Remove &&
				mode !== SearchMode.Split
			) {
				return;
			}

			if (mode === SearchMode.Global) {
				return;
			}

			if (mode === SearchMode.Split) {
				if (!query.valid) {
					if (!input) {
						view.dispatch({
							selection: initialSelection,
						});
					}
					return;
				}

				const newRanges = [];

				for (const sel of initialSelection.ranges) {
					let pos = sel.from;
					const cursor = query.getCursor(view.state, sel.from, sel.to);

					for (let match = cursor.next(); !match.done; match = cursor.next()) {
						if (match.value.from > pos) {
							newRanges.push(EditorSelection.range(pos, match.value.from));
						}
						pos = match.value.to;
					}

					if (pos < sel.to) {
						newRanges.push(EditorSelection.range(pos, sel.to));
					}
				}

				view.dispatch({
					selection:
						newRanges.length === 0
							? initialSelection
							: EditorSelection.create(newRanges, 0),
				});

				return;
			}

			if (mode === SearchMode.Keep || mode === SearchMode.Remove) {
				if (!query.valid) {
					if (!input) {
						view.dispatch({
							selection: initialSelection,
						});
					}
					return;
				}

				const keep = mode === SearchMode.Keep;

				const newRanges = initialSelection.ranges.filter((sel) => {
					const hasMatch = !query!
						.getCursor(view.state, sel.from, sel.to)
						.next().done;

					return hasMatch === keep;
				});

				// like helix, abort when no selections would remain
				if (newRanges.length === 0) {
					view.dispatch({
						selection: initialSelection,
					});
					return;
				}

				const mainIndex = newRanges.indexOf(initialSelection.main);

				view.dispatch({
					selection: EditorSelection.create(
						newRanges,
						mainIndex >= 0 ? mainIndex : newRanges.length - 1,
					),
				});

				return;
			}

			if (mode === SearchMode.Selection) {
				if (!query.valid) {
					if (!input) {
						view.dispatch({
							selection: initialSelection,
						});
					}
					return;
				}

				const selections = [];

				for (const sel of initialSelection.ranges) {
					const match = query.getCursor(view.state, sel.from, sel.to);

					for (const matched of {
						[Symbol.iterator]() {
							return match;
						},
					}) {
						selections.push(matched);
					}
				}

				const newRanges = selections.map((sel) =>
					EditorSelection.range(sel.from, sel.to),
				);

				const newSelection =
					newRanges.length === 0
						? initialSelection
						: EditorSelection.create(newRanges, 0);

				view.dispatch({
					selection: newSelection,
				});

				return;
			}

			let match = query.getCursor(view.state, initialSelection.main.to).next();

			if (match.done) {
				match = query.getCursor(view.state).next();
			}

			if (match.done) {
				reset();
			} else {
				const mode = view.state.field(modeField);
				const matchedSelection = EditorSelection.range(
					match.value.from,
					match.value.to,
				);

				const selection =
					mode.type === ModeType.Select
						? initialSelection.addRange(matchedSelection)
						: matchedSelection;

				view.dispatch({
					selection,
					effects: EditorView.scrollIntoView(matchedSelection, { y: "center" }),
				});
			}
		},

		onClose(accept: boolean) {
			if (!accept) {
				reset();

				return;
			}

			// TODO: previous value
			if (input != null) {
				view.dispatch({
					effects: yankEffect.of(["/", [input]]),
				});
			}

			if (mode === SearchMode.Global) {
				const externalCommands = view.state.facet(externalCommandsFacet);
				const query = input || readSyncRegister(view.state, "/");

				if (query) {
					return externalCommands.global_search?.(query.toString());
				}
			}
		},
	};
}

function searchQuery(query: string) {
	return new SearchQuery({
		search: query,
		regexp: true,
		caseSensitive: /[A-Z]/.test(query),
	});
}

const searchFacet = Facet.define<string | undefined, SearchQuery | undefined>({
	combine(inputs) {
		const input = inputs[0];

		return input ? searchQuery(input) : undefined;
	},
});

type SimpleCommand<M> = (
	view: EditorView,
	mode: M,
) => boolean | undefined | void;

type CheckpointCommand<M> = (
	view: ViewProxy,
	mode: M,
) => boolean | undefined | void;
type CheckpointCommandDef<M> = {
	checkpoint: true | "temp";
	command: CheckpointCommand<M>;
};

type ExplicitCommandDef<M> = SimpleCommand<M> | CheckpointCommandDef<M>;
type CommandDef<M> = ExplicitCommandDef<M> | string;

/**
 * Undoes `count` checkpoints of the helix edit history. Exposed for
 * external undo UI (like app-level actions); the `u` keybinding also
 * runs through here.
 */
/// push an undo checkpoint of a PAST state (a pre-change snapshot),
/// so hosts can mark boundaries like submissions; a state already at
/// the top of the stack dedupes
export function helixAddCheckpoint(view: ViewLike, state: EditorState) {
	const history = view.state.field(historyField, false);
	if (history?.checkpoints[0]?.doc.eq(state.doc) === true) return;
	view.dispatch({
		effects: historyEffect.of({ type: "add", state }),
	});
}

export function helixUndo(
	view: EditorView,
	count = 1,
	extraEffects: StateEffect<unknown>[] = [],
) {
	const { checkpoints, cursor } = view.state.field(historyField);

	const state = checkpoints[cursor + count];

	if (!state) {
		return;
	}

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: state.doc,
		},
		selection: state.selection,
		effects: [
			historyEffect.of({
				type: "move",
				offset: count,
				head: view.state,
			}),
			...extraEffects,
		],
		scrollIntoView: true,
	});
}

/**
 * Redoes `count` checkpoints of the helix edit history; the `U`
 * keybinding also runs through here.
 */
export function helixRedo(
	view: EditorView,
	count = 1,
	extraEffects: StateEffect<unknown>[] = [],
) {
	const { checkpoints, cursor, head } = view.state.field(historyField);

	const nextCursor = cursor - count;

	const state = nextCursor === -1 ? head : checkpoints[nextCursor];

	if (!state) {
		return;
	}

	view.dispatch({
		changes: {
			from: 0,
			to: view.state.doc.length,
			insert: state.doc,
		},
		selection: state.selection,
		effects: [
			historyEffect.of({
				type: "move",
				offset: -count,
			}),
			...extraEffects,
		],
		scrollIntoView: true,
	});
}

function historyKey(
	options: Options,
	action: HistoryAction,
): SimpleCommand<NonInsertMode> {
	return (view, mode) => {
		view.dispatch({
			effects:
				mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
		});
		options.history?.(action);
	};
}

const helixCommandBindings: (options: Options) => {
	insert: Record<string, SimpleCommand<ModeState & { type: ModeType.Insert }>>;
	normal: Record<string, CommandDef<NormalLikeMode>>;
	goto: Record<string, CommandDef<NonInsertMode>>;
	match: Record<string, CommandDef<NonInsertMode>>;
	space: Record<string, CommandDef<NonInsertMode>>;
	view: Record<string, CommandDef<NonInsertMode>>;
	copy: Record<string, CommandDef<NonInsertMode>>;
	paste: Record<string, CommandDef<NonInsertMode>>;
	pasteBefore: Record<string, CommandDef<NonInsertMode>>;
	history: Record<string, CommandDef<NonInsertMode>>;
	leftBracket: Record<string, CommandDef<NonInsertMode>>;
	rightBracket: Record<string, CommandDef<NonInsertMode>>;
} = (options: Options) => ({
	insert: {
		// the platform-native undo gesture must hit helix's history, not
		// the webview's contenteditable undo stack
		["Mod-z"](view) {
			helixUndo(view, 1);
		},
		["Mod-Shift-z"](view) {
			helixRedo(view, 1);
		},
		Backspace(view) {
			deleteCharBackward(view);
		},
		Delete(view) {
			deleteCharForward(view);
		},
		// we need these two due to https://github.com/codemirror/dev/issues/634
		// FIXME: stuff like Shift-<arrow> doesn't quite work with `editor.cursor-shape.insert === "block"`.
		ArrowLeft: cursorCharLeft,
		ArrowRight: cursorCharRight,
		Escape(view, mode) {
			if (mode.expecting) {
				view.dispatch({
					effects: MODE_EFF.INSERT,
				});

				return true;
			}

			view.dispatch({
				effects: [
					MODE_EFF.NORMAL,
					historyEffect.of({ type: "commit", state: view.state }),
				],
				selection: mapSel(view.state.selection, (range) =>
					range.empty ? internalSelToCM(range, view.state.doc) : range,
				),
			});
		},
		["Ctrl-r"](view) {
			view.dispatch({
				effects: modeEffect.of({
					type: ModeType.Insert,
					expecting: {
						minor: "<C-r>",
						callback(view, char, _metadata) {
							readRegister(view.state, insert, char).catch((error) =>
								getCommandPanel(view).showError(error.message),
							);

							function insert(yanked?: Array<string | Text> | undefined) {
								paste(view, yanked, false, 1, { select: false, reset: false });

								view.dispatch({
									effects: MODE_EFF.INSERT,
								});
							}
						},
						metadata: undefined,
					},
				}),
			});
		},
		Tab: indentMore,
		"Shift-Tab": indentLess,
	},
	normal: {
		// this one is special: we let it apply to all other minor modes
		Escape(view, mode_) {
			const mode = mode_ as NonInsertMode;

			if (
				mode.type === ModeType.Normal &&
				mode.minor === MinorMode.Normal &&
				mode.expecting == null &&
				mode.register == null &&
				mode.count == null
			) {
				return true;
			}

			view.dispatch({
				effects: [MODE_EFF.NORMAL],
			});
		},
		["/"](view) {
			const panel = getCommandPanel(view);

			panel.showSearchInput();
		},
		["s"](view) {
			const panel = getCommandPanel(view);

			panel.showSearchInput(SearchMode.Selection);
		},
		["S"](view) {
			const panel = getCommandPanel(view);

			panel.showSearchInput(SearchMode.Split);
		},
		["K"](view) {
			const panel = getCommandPanel(view);

			panel.showSearchInput(SearchMode.Keep);
		},
		["Alt-K"](view) {
			const panel = getCommandPanel(view);

			panel.showSearchInput(SearchMode.Remove);
		},
		["MacAltShift-KeyK"]: "Alt-K",
		["Alt-s"](view) {
			const selections: SelectionRange[] = [];
			const lines = new Set<number>();

			for (const range of view.state.selection.ranges) {
				const start = view.state.doc.lineAt(range.from).number;
				const endLine = view.state.doc.lineAt(range.to);
				const end =
					endLine.from === range.to ? endLine.number - 1 : endLine.number;

				for (let l = start; l <= end; l++) {
					const line = view.state.doc.line(l);

					if (lines.has(line.number)) {
						continue;
					}

					lines.add(line.number);

					selections.push(EditorSelection.range(line.from, line.to));
				}
			}

			view.dispatch({
				selection: EditorSelection.create(selections, 0),
			});
		},
		["MacAlt-KeyS"]: "Alt-s",
		[","](view) {
			if (view.state.selection.ranges.length === 1) {
				return true;
			}

			view.dispatch({
				selection: view.state.selection.asSingle(),
			});
		},
		["Alt-,"](view) {
			const sel = view.state.selection;

			if (sel.ranges.length === 1) {
				return true;
			}

			const ranges = sel.ranges.filter((_, i) => i !== sel.mainIndex);

			view.dispatch({
				selection: EditorSelection.create(
					ranges,
					Math.min(sel.mainIndex, ranges.length - 1),
				),
			});
		},
		["MacAlt-Comma"]: "Alt-,",
		["Alt--"](view) {
			const ranges = view.state.selection.ranges;

			view.dispatch({
				selection: EditorSelection.single(
					ranges[0].from,
					ranges[ranges.length - 1].to,
				),
			});
		},
		["MacAlt-Minus"]: "Alt--",
		["Alt-_"](view) {
			const sel = view.state.selection;
			const merged: SelectionRange[] = [];

			for (const range of sel.ranges) {
				const prev = merged[merged.length - 1];

				if (prev && range.from <= prev.to) {
					merged[merged.length - 1] = EditorSelection.range(
						prev.from,
						Math.max(prev.to, range.to),
					);
				} else {
					merged.push(EditorSelection.range(range.from, range.to));
				}
			}

			view.dispatch({
				selection: EditorSelection.create(
					merged,
					Math.min(sel.mainIndex, merged.length - 1),
				),
			});
		},
		["MacAltShift-Minus"]: "Alt-_",
		["&"]: {
			checkpoint: true,
			command(view) {
				alignSelections(view);
			},
		},
		["("](view) {
			rotateSelection(view, false);
		},
		[")"](view) {
			rotateSelection(view, true);
		},
		["Alt-("]: {
			checkpoint: true,
			command(view) {
				rotateSelectionContents(view, false);
			},
		},
		["Alt-)"]: {
			checkpoint: true,
			command(view) {
				rotateSelectionContents(view, true);
			},
		},
		["MacAltShift-Digit9"]: "Alt-(",
		["MacAltShift-Digit0"]: "Alt-)",
		...countCommands,
		[":"](view, mode) {
			view.dispatch({
				effects: resetMode(mode),
			});

			getCommandPanel(view).showCommandInput();
		},
		["y"](view, mode) {
			getCommandPanel(view).showMessage(yank(view, mode));
		},
		["a"]: {
			checkpoint: "temp",
			command(view) {
				// TODO: extend selection
				view.dispatch({
					effects: MODE_EFF.INSERT,
					selection: mapSel(view.state.selection, (range) =>
						EditorSelection.range(range.to, range.to),
					),
				});
			},
		},
		["A"]: {
			checkpoint: "temp",
			command(view, mode) {
				cursorToLineEnd(view, mode, true);
			},
		},
		["I"]: {
			checkpoint: "temp",
			command(view) {
				view.dispatch({
					effects: MODE_EFF.INSERT,
					selection: mapSel(view.state.selection, (range) => {
						const line = view.state.doc.lineAt(range.from);
						const firstNonWhitespace = line.text.match(/\S/)?.index ?? 0;
						const start = line.from + firstNonWhitespace;

						return EditorSelection.cursor(start);
					}),
				});
			},
		},
		["C"]: {
			checkpoint: true,

			command(view) {
				const { state } = view;

				const main = state.selection.main;

				const currentLine = state.doc.lineAt(main.head);

				if (currentLine.number >= state.doc.lines) {
					return false;
				}

				const col = countColumn(
					currentLine.text,

					state.tabSize,

					main.head - currentLine.from,
				);

				const anchorCol = countColumn(
					currentLine.text,
					state.tabSize,
					main.anchor - currentLine.from,
				);

				for (
					let lineNum = currentLine.number + 1;
					lineNum <= state.doc.lines;
					lineNum++
				) {
					const line = state.doc.line(lineNum);

					const newHeadOff = findColumn(line.text, col, state.tabSize, true);

					if (newHeadOff < 0) {
						continue;
					}

					const newAnchorOff = findColumn(
						line.text,
						anchorCol,
						state.tabSize,
						true,
					);

					if (newAnchorOff < 0) {
						continue;
					}

					const newHead = line.from + newHeadOff;

					const newAnchor = line.from + newAnchorOff;

					const range =
						main.head < main.anchor
							? EditorSelection.range(newHead, newAnchor)
							: EditorSelection.range(newAnchor, newHead);

					view.dispatch({
						selection: state.selection.addRange(range, true),
						userEvent: "select",
					});

					break;
				}
			},
		},
		["Alt-C"]: {
			checkpoint: true,

			command(view) {
				const { state } = view;

				const main = state.selection.main;

				const currentLine = state.doc.lineAt(main.head);

				if (currentLine.number <= 1) {
					return false;
				}

				const col = countColumn(
					currentLine.text,
					state.tabSize,
					main.head - currentLine.from,
				);

				const anchorCol = countColumn(
					currentLine.text,
					state.tabSize,
					main.anchor - currentLine.from,
				);

				for (let lineNum = currentLine.number - 1; lineNum >= 1; lineNum--) {
					const line = state.doc.line(lineNum);

					const newHeadOff = findColumn(line.text, col, state.tabSize, true);

					if (newHeadOff < 0) {
						continue;
					}

					const newAnchorOff = findColumn(
						line.text,
						anchorCol,
						state.tabSize,
						true,
					);

					if (newAnchorOff < 0) {
						continue;
					}

					const newHead = line.from + newHeadOff;

					const newAnchor = line.from + newAnchorOff;

					const range =
						main.head < main.anchor
							? EditorSelection.range(newHead, newAnchor)
							: EditorSelection.range(newAnchor, newHead);

					view.dispatch({
						selection: state.selection.addRange(range, true),
						userEvent: "select",
					});

					break;
				}
			},
		},
		["MacAltShift-KeyC"]: "Alt-C",
		["c"]: {
			checkpoint: "temp",
			command(view) {
				removeText(view, { edit: true });
			},
		},
		["d"]: {
			checkpoint: true,
			command(view) {
				removeText(view);
			},
		},
		["Alt-c"]: {
			checkpoint: "temp",
			command(view) {
				removeText(view, { yank: false, edit: true });
			},
		},
		["MacAlt-KeyC"]: "Alt-c",
		["Alt-d"]: {
			checkpoint: true,
			command(view) {
				removeText(view, { yank: false });
			},
		},
		["MacAlt-KeyD"]: "Alt-d",
		["P"]: {
			checkpoint: true,
			command(view, mode) {
				readRegister(
					view.state,
					(yanked) => paste(view, yanked, true, cmdCount(mode)),
					mode.register,
				).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);
			},
		},
		["p"]: {
			checkpoint: true,
			command(view, mode) {
				readRegister(
					view.state,
					(yanked) => paste(view, yanked, false, cmdCount(mode)),
					mode.register,
				).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);
			},
		},
		["R"]: {
			checkpoint: true,
			command(view, mode) {
				readRegister(view.state, replace, mode.register).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);

				function replace(yanked?: Array<string | Text>) {
					if (!yanked) {
						return;
					}

					const count = cmdCount(mode);
					const yanks = yanksForSelection(view.state.selection, yanked);

					const replacements =
						count === 1
							? yanks
							: yanks.map((yank) => yank.toString().repeat(count));

					const byIndex = new Map(
						view.state.selection.ranges.map((range, i) => [range, i]),
					);

					const tr = view.state.changeByRange((range) => {
						const insert = replacements[byIndex.get(range)!];

						if (!insert) {
							return { range };
						}

						// FIXME: fix ranges
						return {
							range: EditorSelection.range(
								range.from,
								range.from + insert.length,
							),
							changes: {
								from: range.from,
								to: range.to,
								insert: insert,
							},
						};
					});

					view.dispatch({
						...tr,
						effects: [...tr.effects, MODE_EFF.NORMAL],
					});
				}
			},
		},
		["r"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects: modeEffect.of({
						...mode,
						expecting: {
							minor: "r",
							callback: replaceWithChar,
							metadata: view,
						},
					}),
				});
			},
		},
		["w"](view, mode) {
			moveNextWordStart(view, mode);
		},
		["e"](view, mode) {
			moveByGroup(view, mode, true);
		},
		["b"](view, mode) {
			moveByGroup(view, mode, false);
		},
		["v"](view, mode) {
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.SELECT : MODE_EFF.NORMAL,
			});
		},
		["g"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.Goto }),
			});
		},
		["Space"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.Space }),
			});
		},
		["m"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.Match }),
			});
		},
		["z"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.View }),
			});
		},
		["Meta-y"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.Copy }),
			});
		},
		["Meta-p"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.Paste }),
			});
		},
		["Meta-Shift-p"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.PasteBefore }),
			});
		},
		["H"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.History }),
			});
		},
		["i"]: {
			checkpoint: "temp",
			command(view) {
				view.dispatch({
					effects: MODE_EFF.INSERT,
					selection: mapSel(view.state.selection, (range) =>
						EditorSelection.range(range.from, range.from),
					),
				});
			},
		},
		["h"](view, mode) {
			return moveLeft(view, mode);
		},
		["j"]: moveDown,
		["ArrowDown"]: "j",
		["ArrowUp"]: "k",
		["k"]: moveUp,
		["ArrowRight"]: "l",
		["ArrowLeft"]: "h",
		["l"](view, mode) {
			return moveRight(view, mode);
		},
		["%"](view) {
			return selectAll(view);
		},
		["o"]: {
			checkpoint: "temp",
			command(view) {
				openLine(view, true);
			},
		},
		["O"]: {
			checkpoint: "temp",
			command(view) {
				openLine(view, false);
			},
		},
		["f"](view, mode) {
			setFindMode(view, "f", mode, {
				inclusive: true,
				forward: true,
			});
		},
		["F"](view, mode) {
			setFindMode(view, "F", mode, {
				inclusive: true,
				forward: false,
			});
		},
		["t"](view, mode) {
			setFindMode(view, "t", mode, {
				inclusive: false,
				forward: true,
			});
		},
		["T"](view, mode) {
			setFindMode(view, "T", mode, {
				inclusive: false,
				forward: false,
			});
		},
		["u"](view, mode) {
			helixUndo(view, cmdCount(mode), [resetCount(mode)]);
		},
		["U"](view, mode) {
			helixRedo(view, cmdCount(mode), [resetCount(mode)]);
		},
		// the platform-native undo gesture must hit helix's history, not the
		// webview's contenteditable undo stack
		["Mod-z"](view, mode) {
			helixUndo(view, cmdCount(mode), [resetCount(mode)]);
		},
		["Mod-Shift-z"](view, mode) {
			helixRedo(view, cmdCount(mode), [resetCount(mode)]);
		},
		["x"](view, mode) {
			function extend(range: SelectionRange) {
				const startLine = view.state.doc.lineAt(range.from);
				let endLine = view.state.doc.lineAt(range.to);

				if (!range.empty && range.to === endLine.from) {
					endLine = view.state.doc.line(endLine.number - 1);
				}

				const ideal = EditorSelection.range(
					startLine.from,
					Math.min(
						view.state.doc.length,
						endLine.to + view.state.lineBreak.length,
					),
				);

				const perfectLineSelection =
					ideal.from === range.from && ideal.to === range.to;

				if (perfectLineSelection || mode.count) {
					const nextLineNumber = Math.min(
						endLine.number + cmdCount(mode),
						view.state.doc.lines,
					);
					const nextLine = view.state.doc.line(nextLineNumber);

					return EditorSelection.range(
						startLine.from,
						Math.min(
							view.state.doc.length,
							nextLine.to + view.state.lineBreak.length,
						),
					);
				} else {
					return ideal;
				}
			}

			view.dispatch({
				selection: mapSel(view.state.selection, extend),
				effects: resetCount(mode),
			});

			return true;
		},
		["X"](view) {
			view.dispatch({
				selection: mapSel(view.state.selection, (range) => {
					const startLine = view.state.doc.lineAt(range.from);
					let endLine = view.state.doc.lineAt(range.to);

					if (!range.empty && range.to === endLine.from) {
						endLine = view.state.doc.line(endLine.number - 1);
					}

					return EditorSelection.range(
						startLine.from,
						Math.min(
							view.state.doc.length,
							endLine.to + view.state.lineBreak.length,
						),
					);
				}),
			});
		},
		["Alt-x"](view) {
			const { doc, lineBreak } = view.state;

			view.dispatch({
				selection: mapSel(view.state.selection, (range) => {
					const startLine = doc.lineAt(range.from);
					const endLine = doc.lineAt(range.to);

					// line bounds are line starts (end of the previous line's
					// newline); shrink both ends inward to them
					let from = range.from;
					if (from !== startLine.from) {
						if (startLine.number >= doc.lines) return range;
						from = startLine.to + lineBreak.length;
					}

					let to = range.to;
					const atDocEnd = to === doc.length && endLine.to === doc.length;
					if (to !== endLine.from && !atDocEnd) {
						to = endLine.from;
					}

					if (to <= from) return range;

					return EditorSelection.range(from, to);
				}),
			});
		},
		["MacAlt-KeyX"]: "Alt-x",
		["n"](view, mode) {
			const query = view.state.facet(searchFacet);

			view.dispatch({
				effects: resetCountAndRegister(mode),
			});

			if (!query?.valid) {
				if (query) {
					showSearchError(view, query);
				}

				return true;
			}

			let cursor = query.getCursor(view.state, view.state.selection.main.to);

			let match: ReturnType<(typeof cursor)["next"]>;
			const matches: Array<{ from: number; to: number }> = [];

			let found = false;
			let wrapped = false;

			for (let _i = 0; _i < cmdCount(mode); _i++) {
				match = cursor.next();
				found ||= !match.done;

				if (match.done) {
					cursor = query.getCursor(view.state);
					wrapped = true;
					match = cursor.next();
					found ||= !match.done;
				}

				if (!match.done) {
					matches.push(match.value);
				}

				if (!found) {
					getCommandPanel(view).showError("No more matches");

					return;
				}
			}

			let newSel = view.state.selection;
			const isSelect = mode.type === ModeType.Select;
			for (const match of matches) {
				const range = EditorSelection.range(match.from, match.to);
				if (isSelect) {
					newSel = newSel.addRange(range);
				} else {
					newSel = newSel.replaceRange(range);
				}
			}

			view.dispatch({
				selection: newSel,
				scrollIntoView: true,
			});

			if (wrapped) {
				getCommandPanel(view).showMessage("Wrapped around document");
			}
		},
		["N"](view, mode) {
			const query = view.state.facet(searchFacet);

			if (!query?.valid) {
				if (query) {
					showSearchError(view, query);
				}

				view.dispatch({
					effects: resetCount(mode),
				});

				return true;
			}

			const isSelect = mode.type === ModeType.Select;

			const result = backwardsSearch(
				view.state,
				query,
				mode,
				(matches, main) => {
					let selection: EditorSelection | SelectionRange =
						view.state.selection;
					let matchedRange = selection.main;

					for (let i = matches.length - 1; i >= 0; i--) {
						const match = matches[i];
						matchedRange = EditorSelection.range(match.from, match.to);
						selection = isSelect
							? selection.addRange(matchedRange)
							: selection.replaceRange(matchedRange);
					}

					if (main != null) {
						const match = matches[(matches.length - main) % matches.length];

						matchedRange = EditorSelection.range(match.from, match.to);
						selection = isSelect
							? selection.addRange(matchedRange)
							: selection.replaceRange(matchedRange);
					}

					view.dispatch({
						selection: selection,
						effects: EditorView.scrollIntoView(matchedRange, { y: "center" }),
					});
				},
			);

			if (result?.wrapped) {
				getCommandPanel(view).showMessage("Wrapped around document");
			} else if (result?.match === false) {
				getCommandPanel(view).showError("No more matches");
			}

			view.dispatch({
				effects: resetCountAndRegister(mode),
			});
		},
		["Ctrl-a"]: {
			checkpoint: true,
			command(view) {
				changeNumber(view, true);
			},
		},
		["Ctrl-x"]: {
			checkpoint: true,
			command(view) {
				changeNumber(view, false);
			},
		},
		["Ctrl-d"](view, mode) {
			moveByHalfPage(view, mode, true);
		},
		["PageDown"]: "Ctrl-d",
		["PageUp"]: "Ctrl-u",
		["Ctrl-u"](view, mode) {
			moveByHalfPage(view, mode, false);
		},
		[";"](view) {
			withHelixSelection(view, () => {
				view.dispatch({
					selection: mapSel(view.state.selection, (range) =>
						EditorSelection.cursor(range.head),
					),
					scrollIntoView: true,
				});

				return true;
			});
		},
		["Alt-;"](view) {
			view.dispatch({
				selection: mapSel(view.state.selection, (range) =>
					rangeIsAtomic(range, view.state.doc)
						? range
						: EditorSelection.range(range.head, range.anchor),
				),
				scrollIntoView: true,
			});
		},
		["MacAlt-Semicolon"]: "Alt-;",
		["Alt-:"](view) {
			view.dispatch({
				selection: mapSel(view.state.selection, (range) =>
					rangeIsAtomic(range, view.state.doc)
						? range
						: EditorSelection.range(range.from, range.to),
				),
			});
		},
		["MacAlt-Colon"]: "Alt-:",
		["Alt-ArrowUp"](view) {
			// FIXME: selection direction
			expandSyntaxHistory(
				view.state,
				(start, dispatch) => {
					view.dispatch(start);

					selectParentSyntax({
						state: view.state,
						dispatch,
					});
				},
				(spec) => view.dispatch(spec),
			);
		},
		["Alt-o"]: "Alt-ArrowUp",
		["Alt-i"]: "Alt-ArrowDown",
		["MacAlt-KeyO"]: "Alt-o",
		["MacAlt-KeyI"]: "Alt-i",
		["Alt-ArrowDown"](view) {
			const result = undoSyntaxHistory(view.state);

			if (result) {
				view.dispatch(result);
			}
		},
		["Alt-ArrowRight"](view) {
			moveToSibling(view, true);
		},
		["Alt-n"]: "Alt-ArrowRight",
		["MacAlt-KeyN"]: "Alt-n",
		["Alt-ArrowLeft"](view) {
			moveToSibling(view, false);
		},
		["Alt-p"]: "Alt-ArrowLeft",
		["MacAlt-KeyP"]: "Alt-p",
		["Alt-a"](view) {
			selectSyntaxFamily(view, false);
		},
		["MacAlt-KeyA"]: "Alt-a",
		["Alt-I"](view) {
			selectSyntaxFamily(view, true);
		},
		["Alt-Shift-ArrowDown"]: "Alt-I",
		["MacAltShift-KeyI"]: "Alt-I",
		["Alt-e"](view, mode) {
			moveParentNodeBoundary(view, mode, true);
		},
		["MacAlt-KeyE"]: "Alt-e",
		["Alt-b"](view, mode) {
			moveParentNodeBoundary(view, mode, false);
		},
		["MacAlt-KeyB"]: "Alt-b",
		["Ctrl-c"]: {
			checkpoint: true,
			command(view) {
				toggleComment(view);

				view.original.dispatch({
					effects: MODE_EFF.NORMAL,
				});
			},
		},
		[">"]: {
			checkpoint: true,
			command(view) {
				return indentMore(view);
			},
		},
		["<"]: {
			checkpoint: true,
			command(view) {
				return indentLess(view);
			},
		},
		["`"]: {
			checkpoint: true,
			command(view) {
				changeCase(view, false);
			},
		},
		["Alt-`"]: {
			checkpoint: true,
			command(view) {
				changeCase(view, true);
			},
		},
		["MacAlt-Backquote"]: "Alt-`",
		["~"]: {
			checkpoint: true,
			command(view) {
				changeCase(view);
			},
		},
		["*"](view) {
			const yanked = new Set(
				view.state.selection.ranges.map((range) =>
					escapeRegex(view.state.doc.sliceString(range.from, range.to)),
				),
			);
			const search = [...yanked].join("|");

			// FIXME: add \b
			view.dispatch({
				effects: yankEffect.of(["/", [search]]),
			});

			getCommandPanel(view).showMessage(`register '/' set to '${search}'`);
		},
		["_"](view) {
			view.dispatch({
				selection: mapSel(view.state.selection, (range) => {
					const selected = view.state.doc
						.slice(range.from, range.to)
						.toString();

					const trimmed = selected.trim();

					if (trimmed === selected) {
						return range;
					}

					const startOffset = selected.indexOf(trimmed);
					const endOffset = selected.length - trimmed.length - startOffset;

					const anchor =
						range.anchor === range.from
							? range.anchor + startOffset
							: range.anchor - endOffset;
					const head =
						range.head === range.to
							? range.head - endOffset
							: range.head + startOffset;

					return EditorSelection.range(anchor, head);
				}),
			});
		},
		["Home"]: cursorToLineStart,
		["End"]: cursorToLineEnd,
		["J"]: {
			checkpoint: true,
			command(view) {
				joinLines(view, false);
			},
		},
		["Alt-J"]: {
			checkpoint: true,
			command(view) {
				// like J, but select the inserted spaces
				joinLines(view, true);
			},
		},
		["MacAltShift-KeyJ"]: "Alt-J",
		["["](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.LeftBracket }),
			});
		},
		["]"](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, { minor: MinorMode.RightBracket }),
			});
		},
		[`"`](view, mode) {
			view.dispatch({
				effects: overwriteMode(mode, {
					expecting: {
						minor: `"`,
						metadata: undefined,
						callback(view, char, _metadata) {
							view.dispatch({
								effects: modeEffect.of({ ...mode, register: char }),
							});
						},
					},
				}),
			});
		},
		Tab() {
			// FIXME: jumplist
		},
		["Shift-Tab"]() {
			// ignore
		},
	},
	goto: {
		["g"](view, mode) {
			const isNormal = mode.type === ModeType.Normal;

			withHelixSelection(view, () =>
				isNormal ? cursorDocStart(view) : selectDocStart(view),
			);

			view.dispatch({
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["e"](view, mode) {
			const isNormal = mode.type === ModeType.Normal;

			const start = view.state.selection.ranges[0].from;

			const lastLine = view.state.doc.line(view.state.doc.lines);

			const line =
				lastLine.text || view.state.doc.lines === 1
					? lastLine
					: view.state.doc.line(view.state.doc.lines - 1);
			const end = line.from;

			view.dispatch({
				selection: internalSelToCM(
					isNormal
						? EditorSelection.cursor(end)
						: EditorSelection.range(start, end),
					view.state.doc,
				),
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				scrollIntoView: true,
			});
		},
		["."](view, mode) {
			const isNormal = mode.type === ModeType.Normal;

			const pos = view.state.field(lastModifiedField);

			if (pos == null) {
				view.dispatch({
					effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				return;
			}

			const start = view.state.selection.ranges[0].from;
			const target = Math.min(pos, view.state.doc.length);

			view.dispatch({
				selection: internalSelToCM(
					isNormal
						? EditorSelection.cursor(target)
						: EditorSelection.range(start, target),
					view.state.doc,
				),
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				scrollIntoView: true,
			});
		},
		["h"]: cursorToLineStart,
		["j"](view, mode) {
			const isNormal = mode.type === ModeType.Normal;

			moveDown(view, mode);

			view.dispatch({
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["k"](view, mode) {
			const isNormal = mode.type === ModeType.Normal;

			moveUp(view, mode);

			view.dispatch({
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["l"]: cursorToLineEnd,
		["s"]: cursorToFirstNonBlank,
		["n"](view, mode) {
			const externalCommandDefs = view.state.facet(externalCommandsFacet);

			const result = externalCommandDefs[":buffer-next"]?.();

			getCommandPanel(view).showMessage(result);

			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["p"](view, mode) {
			const externalCommandDefs = view.state.facet(externalCommandsFacet);

			const result = externalCommandDefs[":buffer-previous"]?.();

			getCommandPanel(view).showMessage(result);

			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["f"](view, mode) {
			let pos = view.state.selection.main.anchor;
			options.openLink?.(pos, view.state);
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
	},
	match: {
		["s"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects: modeEffect.of({
						type: mode.type,
						minor: MinorMode.Match,
						expecting: {
							minor: "s",
							callback: surround,
							metadata: view,
						},
					}),
				});
			},
		},
		["r"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects: modeEffect.of({
						type: mode.type,
						minor: MinorMode.Match,
						expecting: {
							minor: "r",
							callback(view, from, _metadata) {
								view.dispatch({
									effects: modeEffect.of({
										type: mode.type,
										minor: MinorMode.Match,
										expecting: {
											minor: `r${from}`,
											callback: surroundReplace,
											metadata: from,
										},
									}),
								});
							},
							metadata: undefined,
						},
					}),
				});
			},
		},
		["d"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects: modeEffect.of({
						type: mode.type,
						minor: MinorMode.Match,
						expecting: {
							minor: "d",
							callback: surroundDelete,
							metadata: undefined,
						},
					}),
				});
			},
		},
		["m"](view, mode) {
			const bracketSelections = matchBracket(view) ?? undefined;

			const isNormal = mode.type === ModeType.Normal;

			const selections = bracketSelections.map((bracketSelection) => {
				if (bracketSelection == null) {
					return undefined;
				}

				let selection = EditorSelection.range(
					bracketSelection.from,
					bracketSelection.to,
				);

				if (!isNormal) {
					const bracketCursor = bracketSelection.from;
					const internal = cmSelToInternal(view.state.selection.main, view);

					selection = internalSelToCM(
						EditorSelection.range(internal.anchor, bracketCursor),
						view.state.doc,
					);
				}

				return selection;
			});

			view.dispatch({
				selection: EditorSelection.create(
					view.state.selection.ranges.map((range, i) => selections[i] ?? range),
					view.state.selection.mainIndex,
				),
				effects: isNormal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				scrollIntoView: true,
			});
		},
		["a"](view, mode) {
			view.dispatch({
				effects: modeEffect.of({
					type: mode.type,
					minor: MinorMode.Match,
					expecting: {
						minor: "a",
						callback: extendToDelimiters,
						metadata: true,
					},
				}),
			});
		},
		["i"](view, mode) {
			view.dispatch({
				effects: modeEffect.of({
					type: mode.type,
					minor: MinorMode.Match,
					expecting: {
						minor: "i",
						callback: extendToDelimiters,
						metadata: false,
					},
				}),
			});
		},
	},
	view: {
		["z"](view) {
			view.dispatch({
				effects: [
					EditorView.scrollIntoView(view.state.selection.main.head, {
						y: "center",
					}),
					MODE_EFF.NORMAL,
				],
			});
		},
		["c"]: "z",
		["t"](view) {
			view.dispatch({
				effects: [
					EditorView.scrollIntoView(view.state.selection.main.head, {
						y: "start",
						yMargin: 100,
					}),
					MODE_EFF.NORMAL,
				],
			});
		},
		["b"](view) {
			view.dispatch({
				effects: [
					EditorView.scrollIntoView(view.state.selection.main.head, {
						y: "end",
						yMargin: 100,
					}),
					MODE_EFF.NORMAL,
				],
			});
		},
	},
	copy: {
		["Space"](view, mode) {
			options.copySelection?.rich?.(view);
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["r"](view, mode) {
			options.copySelection?.html?.(view);
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["m"](view, mode) {
			options.copySelection?.markdown?.(view);
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
	},
	// the handlers insert asynchronously through the checkpoint proxy
	// for one undo step
	paste: {
		["Space"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects:
						mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				options.pasteSelection?.rich?.(view);
			},
		},
		["r"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects:
						mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				options.pasteSelection?.html?.(view);
			},
		},
		["m"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects:
						mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				options.pasteSelection?.markdown?.(view);
			},
		},
		["s"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects:
						mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				options.insertSnippet?.(view, false);
			},
		},
	},
	pasteBefore: {
		["s"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({
					effects:
						mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
				});
				options.insertSnippet?.(view, true);
			},
		},
	},
	history: {
		["h"]: historyKey(options, "toggle"),
		["n"]: historyKey(options, "next"),
		["p"]: historyKey(options, "previous"),
		["N"]: historyKey(options, "nextDay"),
		["P"]: historyKey(options, "previousDay"),
		["t"]: historyKey(options, "timeBefore"),
		["T"]: historyKey(options, "timeAfter"),
		["d"]: historyKey(options, "diff"),
		["D"]: historyKey(options, "diffMinus"),
		["r"]: historyKey(options, "restore"),
	},
	space: {
		["y"](view, mode) {
			getCommandPanel(view).showMessage(yank(view, mode, "+"));
		},
		["v"](view, mode) {
			view.dispatch({ effects: MODE_EFF.NORMAL });

			toggleFold(view);
		},
		["V"](view, mode) {
			view.dispatch({ effects: MODE_EFF.NORMAL });
			const state = view.state;
			let folded = foldedRanges(state);
			if (folded.size == 0) {
				foldAll(view);
			} else {
				unfoldAll(view);
			}
		},
		["p"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({ effects: MODE_EFF.NORMAL });

				readRegister(
					view.state,
					(yanked) => paste(view, yanked, false, cmdCount(mode)),
					"+",
				).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);
			},
		},
		["P"]: {
			checkpoint: true,
			command(view, mode) {
				view.dispatch({ effects: MODE_EFF.NORMAL });

				readRegister(
					view.state,
					(yanked) => paste(view, yanked, true, cmdCount(mode)),
					"+",
				).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);
			},
		},
		// FIXME: align with the non-clipboard one
		["R"]: {
			checkpoint: true,
			command(view) {
				view.dispatch({ effects: MODE_EFF.NORMAL });
				readRegister(
					view.state,
					(yanked) => {
						const tr = view.state.replaceSelection(yanked![0]);
						view.dispatch(tr);
					},
					"+",
				).catch((error) =>
					getCommandPanel(view.original).showError(error.message),
				);
			},
		},
		["f"](view, mode) {
			const externalCommandDefs = view.state.facet(externalCommandsFacet);

			const result = externalCommandDefs.file_picker?.();

			getCommandPanel(view).showMessage(result);

			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["b"](view, mode) {
			const externalCommandsDef = view.state.facet(externalCommandsFacet);

			const result = externalCommandsDef.buffer_picker?.();

			getCommandPanel(view).showMessage(result);

			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["/"](view, mode) {
			const enabled =
				view.state.facet(externalCommandsFacet).global_search != null;

			if (enabled) {
				getCommandPanel(view).showSearchInput(SearchMode.Global);
			}

			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		},
		["c"]: {
			checkpoint: true,

			command(view) {
				view.dispatch({ effects: MODE_EFF.NORMAL });

				toggleComment(view);
			},
		},
	},
	leftBracket: {
		...countCommands,
		["Space"]: {
			checkpoint: true,
			command(view) {
				insertLine(view, false);
			},
		},
		["g"]: historyKey(options, "previousChange"),
	},
	rightBracket: {
		...countCommands,
		["Space"]: {
			checkpoint: true,
			command(view) {
				insertLine(view, true);
			},
		},
		["g"]: historyKey(options, "nextChange"),
	},
});

/// helix `w`: head lands on the next word start, selecting the rest of
/// the current word run plus the whitespace after it; starting on a word
/// boundary re-anchors at the head, so repeated presses walk word by word
function moveNextWordStart(view: EditorView, mode: NormalLikeMode) {
	const normal = mode.type === ModeType.Normal;
	const doc = view.state.doc;
	const categorize = view.state.charCategorizer(0);
	const catAt = (pos: number): CharCategory | null => {
		if (pos >= doc.length) return null;
		return categorize(doc.sliceString(pos, nextClusterBreak(doc, pos, true)));
	};
	const tr = view.state.changeByRange((range) => {
		const backward = range.head < range.anchor;
		const start = backward
			? nextClusterBreak(doc, range.head, true)
			: range.head;
		if (start >= doc.length) return { range };
		let head = start;
		const startCat = catAt(head);
		if (startCat !== CharCategory.Space) {
			while (head < doc.length && catAt(head) === startCat) {
				head = nextClusterBreak(doc, head, true);
			}
		}
		while (head < doc.length && catAt(head) === CharCategory.Space) {
			head = nextClusterBreak(doc, head, true);
		}
		if (head === start) return { range };

		let anchor = range.anchor;
		if (normal) {
			const cursor = nextClusterBreak(doc, start, false);
			anchor = catAt(cursor) === catAt(start) ? cursor : start;
		} else if (backward) {
			const newCursor = nextClusterBreak(doc, head, false);
			if (newCursor >= range.anchor) {
				anchor = nextClusterBreak(doc, range.anchor, false);
			} else {
				head = newCursor;
			}
		}
		return { range: EditorSelection.range(anchor, head) };
	});
	view.dispatch(tr);
}

function moveByGroup(view: EditorView, mode: NormalLikeMode, forward: boolean) {
	const normal = mode.type === ModeType.Normal;

	const tr = view.state.changeByRange((range) => {
		const rangeForward = rangeIsForward(range);
		const [headCursor, anchorCursor] = rangeIsAtomic(range, view.state.doc)
			? [range, range]
			: [
					EditorSelection.range(
						nextClusterBreak(view.state.doc, range.head, !rangeForward),
						range.head,
					),
					EditorSelection.range(
						range.anchor,
						nextClusterBreak(view.state.doc, range.anchor, rangeForward),
					),
				];

		let nextAnchor = forward ? headCursor.from : headCursor.to;

		let nextHead = view.moveByGroup(
			EditorSelection.cursor(nextAnchor),
			forward,
		).head;

		const oldEnd = forward ? headCursor.to : headCursor.from;

		if (nextHead === oldEnd) {
			nextAnchor = nextHead;

			nextHead = view.moveByGroup(
				EditorSelection.cursor(nextAnchor),
				forward,
			).head;
		}

		const nextRange = EditorSelection.range(nextAnchor, nextHead);

		if (!normal) {
			const nextHeadCursor = rangeIsAtomic(nextRange, view.state.doc)
				? nextRange
				: EditorSelection.range(
						nextClusterBreak(view.state.doc, nextRange.head, !forward),
						nextRange.head,
					);
			[nextAnchor, nextHead] =
				nextHeadCursor.to < anchorCursor.from
					? [anchorCursor.to, nextHeadCursor.from]
					: [anchorCursor.from, nextHeadCursor.to];

			const range = EditorSelection.range(nextAnchor, nextHead);

			return {
				range,
			};
		}

		return {
			range: nextRange,
		};
	});

	view.dispatch(tr);
}

function toCodemirrorKeymap(
	keybindings: ReturnType<typeof helixCommandBindings>,
) {
	const allKeys = [
		...new Set(
			Object.values(keybindings)
				.flat()
				.flatMap((binding) => Object.keys(binding)),
		),
	];

	function apply<M>(def: ExplicitCommandDef<M>, view: EditorView, mode: M) {
		if (typeof def === "function") {
			return def(view, mode);
		} else {
			const temp = def.checkpoint === "temp";

			// one command invocation = one undo checkpoint, even when the
			// command dispatches several transactions (like removeText)
			let committed = false;

			return def.command(
				{
					original: view,
					dispatch(...args: any[]) {
						if (committed) {
							view.dispatch(...args);
						} else {
							committed = true;
							view.dispatch(commitToHistory(view, temp), ...args);
						}
					},
					get state() {
						return view.state;
					},
				},
				mode,
			);
		}
	}

	function getExplicitCommand<M>(
		key: string,
		bindings: Record<string, CommandDef<M>>,
	) {
		while (true) {
			const binding = bindings[key];

			if (typeof binding === "string") {
				key = binding;

				continue;
			}

			return binding;
		}
	}

	const codemirrorKeybindings: KeyBinding[] = [];
	const altKeybindings: { run: Command; key: string; shift: boolean }[] = [];
	const charCommands = new Map<string, Command>();

	for (const key of allKeys) {
		const insertCommand = getExplicitCommand(key, keybindings.insert) as
			| SimpleCommand<ModeState & { type: ModeType.Insert }>
			| undefined;
		const normalCommand = getExplicitCommand(key, keybindings.normal) as
			| ExplicitCommandDef<NormalLikeMode>
			| undefined;
		const gotoCommand = getExplicitCommand(key, keybindings.goto) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const matchCommand = getExplicitCommand(key, keybindings.match) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const viewCommand = getExplicitCommand(key, keybindings.view) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const copyCommand = getExplicitCommand(key, keybindings.copy) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const historyCommand = getExplicitCommand(key, keybindings.history) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const pasteCommand = getExplicitCommand(key, keybindings.paste) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const pasteBeforeCommand = getExplicitCommand(
			key,
			keybindings.pasteBefore,
		) as ExplicitCommandDef<NonInsertMode> | undefined;
		const spaceCommand = getExplicitCommand(key, keybindings.space) as
			| ExplicitCommandDef<NonInsertMode>
			| undefined;
		const leftBracketCommand = getExplicitCommand(
			key,
			keybindings.leftBracket,
		) as ExplicitCommandDef<NonInsertMode> | undefined;
		const rightBracketCommand = getExplicitCommand(
			key,
			keybindings.rightBracket,
		) as ExplicitCommandDef<NonInsertMode> | undefined;

		const esc = key === "Escape";
		const isChar = key.length === 1 || key === "Space";

		const command = (view: EditorView) => {
			const mode = view.state.field(modeField);

			if (mode.type === ModeType.Insert) {
				if (insertCommand) {
					return insertCommand(view, mode) ?? true;
				} else {
					return false;
				}
			}

			if (mode.expecting && isChar) {
				return false;
			}

			let result: boolean | void | undefined;

			if (esc || (mode.minor === MinorMode.Normal && normalCommand)) {
				result = apply(normalCommand!, view, mode as any);
			} else if (mode.minor === MinorMode.Goto && gotoCommand) {
				result = apply(gotoCommand, view, mode);
			} else if (mode.minor === MinorMode.Match && matchCommand) {
				result = apply(matchCommand, view, mode);
			} else if (mode.minor === MinorMode.Space && spaceCommand) {
				result = apply(spaceCommand, view, mode);
			} else if (mode.minor === MinorMode.View && viewCommand) {
				result = apply(viewCommand, view, mode);
			} else if (mode.minor === MinorMode.Copy && copyCommand) {
				result = apply(copyCommand, view, mode);
			} else if (mode.minor === MinorMode.Paste && pasteCommand) {
				result = apply(pasteCommand, view, mode);
			} else if (mode.minor === MinorMode.PasteBefore && pasteBeforeCommand) {
				result = apply(pasteBeforeCommand, view, mode);
			} else if (mode.minor === MinorMode.History && historyCommand) {
				result = apply(historyCommand, view, mode);
			} else if (mode.minor === MinorMode.LeftBracket && leftBracketCommand) {
				result = apply(leftBracketCommand, view, mode);
			} else if (mode.minor === MinorMode.RightBracket && rightBracketCommand) {
				result = apply(rightBracketCommand, view, mode);
			} else {
				return false;
			}

			return result ?? true;
		};

		if (isChar) {
			charCommands.set(key, command);
		}

		if (key.startsWith("MacAltShift-")) {
			altKeybindings.push({
				key: key.replace("MacAltShift-", ""),
				shift: true,
				run: command,
			});
		} else if (key.startsWith("MacAlt-")) {
			// macos doesn't work with alt, and codemirror provides no native way to deal with this
			altKeybindings.push({
				key: key.replace("MacAlt-", ""),
				shift: false,
				run: command,
			});
		} else {
			codemirrorKeybindings.push({
				key,
				run: command,
			});
		}
	}

	return {
		keybindings: codemirrorKeybindings,
		charCommands,
		altKeybindingsHandler: EditorView.domEventHandlers({
			keydown(e, view) {
				if (e.metaKey || e.ctrlKey) return;

				if (!e.altKey) return;
				for (let keybind of altKeybindings) {
					if (e.code == keybind.key && e.shiftKey == keybind.shift) {
						keybind.run(view);
						// prevent the macos alt-combo character (e.g. apple logo
						// for alt-shift-k) from being typed into whatever ends up
						// focused, such as a panel input the command just opened
						e.preventDefault();
						e.stopPropagation();
						return true;
					}
				}
			},
		}),
	};
}

const cursorMark = Decoration.mark({ class: "cm-hx-cursor" });
const cursorMarkPrimary = Decoration.mark({
	class: "cm-hx-cursor cm-hx-cursor-primary",
});

function endlineLayerBase(view: EditorView) {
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

const endlineCursorLayer = layer({
	above: true,
	class: "cm-hx-endline-layer",
	markers(view) {
		const doc = view.state.doc;
		const { selection } = view.state;
		const markers: RectangleMarker[] = [];
		selection.ranges.forEach((range, i) => {
			const headSel = internalSelToCM(
				EditorSelection.cursor(cmSelToInternal(range, doc).head),
				doc,
			);
			const line = doc.lineAt(headSel.head);
			if (headSel.from !== doc.length && line.to !== headSel.from) return;
			const coords = view.coordsAtPos(headSel.from, -1);
			if (coords == null) return;
			const base = endlineLayerBase(view);
			const primary = i === selection.mainIndex;
			markers.push(
				new RectangleMarker(
					primary
						? "cm-hx-cursor cm-hx-cursor-endline cm-hx-cursor-primary"
						: "cm-hx-cursor cm-hx-cursor-endline",
					coords.left - base.left,
					coords.top - base.top,
					view.defaultCharacterWidth,
					coords.bottom - coords.top,
				),
			);
		});
		return markers;
	},
	update(update) {
		return (
			update.docChanged ||
			update.selectionSet ||
			update.viewportChanged ||
			update.geometryChanged ||
			update.startState.field(modeField) !== update.state.field(modeField)
		);
	},
});
const selectionMark = Decoration.mark({ class: "cm-hx-selection" });
const selectionMarkPrimary = Decoration.mark({
	class: "cm-hx-selection cm-hx-selection-primary",
});

function drawCursorMark(selection: EditorSelection, doc: Text) {
	const decorations: Range<Decoration>[] = [];

	selection.ranges.forEach((range, i) => {
		const primary = i === selection.mainIndex;

		const headSel = internalSelToCM(
			EditorSelection.cursor(cmSelToInternal(range, doc).head),
			doc,
		);

		const cursorFrom = Math.min(headSel.head, headSel.anchor);
		const cursorTo = Math.max(headSel.head, headSel.anchor);

		// mapping a widened block range through a changes-only transaction
		// can leave it inverted (from > to as stored), since codemirror maps
		// the two sides with opposite association; normalize before drawing
		const rangeFrom = Math.min(range.from, range.to);
		const rangeTo = Math.max(range.from, range.to);
		if (
			rangeFrom < rangeTo &&
			!(rangeFrom === cursorFrom && rangeTo === cursorTo)
		) {
			decorations.push(
				(primary ? selectionMarkPrimary : selectionMark).range(
					rangeFrom,
					rangeTo,
				),
			);
		}

		const line = doc.lineAt(headSel.head);

		// a changes-only transaction can map a widened block cursor to a
		// collapsed or inverted range (seen when the block spans a line
		// break); marks are direction-less, so draw the normalized range
		// and skip it when empty
		if (
			headSel.from !== doc.length &&
			line.to !== headSel.from &&
			cursorFrom < cursorTo
		) {
			decorations.push(
				(primary ? cursorMarkPrimary : cursorMark).range(cursorFrom, cursorTo),
			);
		}
	});

	return Decoration.set(decorations, true);
}

function letThrough(tr: Transaction) {
	return tr;
}

const selectByClickFilter = EditorState.transactionFilter.from(
	modeField,
	(mode) =>
		mode.type === ModeType.Insert
			? letThrough
			: (tr) => {
					const userEvent = tr.annotation(Transaction.userEvent);

					if (userEvent !== "select.pointer") {
						return tr;
					}

					const selection = tr.newSelection.main;

					if (!selection.empty) {
						return tr;
					}

					return [
						tr,
						{
							selection: internalSelToCM(selection, tr.newDoc),
						},
					];
				},
);

const unhandledCommandsFilter = EditorState.transactionFilter.from(
	modeField,
	(mode) =>
		mode.type === ModeType.Insert
			? letThrough
			: (tr) => {
					const userEvent = tr.annotation(Transaction.userEvent);

					if (userEvent == null) {
						return tr;
					}

					// unrelated: prevent drag and drop
					if (userEvent === "input.drop" || userEvent === "move.drop") {
						return [];
					}

					if (!userEvent.startsWith("input")) {
						return tr;
					}

					if (!userEvent.startsWith("input.type")) {
						return tr;
					}

					if (mode.minor !== MinorMode.Normal) {
						return {
							effects:
								mode.type === ModeType.Normal
									? MODE_EFF.NORMAL
									: MODE_EFF.SELECT,
						};
					}

					return [];
				},
);

// TODO: this trick doesn't work with compositing. We have to
// bite the bullet and let an external source of input take care of this.
const expectingInputHandler = EditorView.inputHandler.from(
	modeField,
	(mode) => (view, _from, _to, text) => {
		if (mode.expecting) {
			mode.expecting.callback(view, text, mode.expecting.metadata);
			return true;
		}

		return false;
	},
);

const modeUpdateListener = EditorView.updateListener.of((viewUpdate) => {
	const { state, startState } = viewUpdate;

	const panel = getPanel(viewUpdate.view, statusPanel) as ReturnType<
		typeof statusPanel
	>;

	const mode = state.field(modeField);
	// if helix was no enabled before (when using compartments) this could throw
	const startMode = startState.field(modeField, false);

	if (mode !== startMode) {
		const startExternalMode = startMode ? toExternalMode(startMode) : undefined;
		const externalMode = toExternalMode(mode);

		if (
			startExternalMode !== externalMode ||
			(mode as NonInsertMode).register !==
				(startMode as NonInsertMode | undefined)?.register
		) {
			panel.setMode(externalMode, (mode as NonInsertMode).register);
		}
	}

	panel.setLineCol();
});

export type HelixModeColorSet = {
	cursor?: string;
	cursorPrimary?: string;
	selection?: string;
	selectionPrimary?: string;
};

export type HelixModeColors = {
	/// text color inside block cursors
	cursorFg?: string;
	normal?: HelixModeColorSet;
	select?: HelixModeColorSet;
};

/// the default mode-distinguishing colors (normal blues, select golds)
/// as --hx-* variables; hosts override per key, replace wholesale with
/// their own theme via `modeColors: false`, or redefine the variables
/// in plain CSS
export function helixModeColors(colors: HelixModeColors = {}): Extension {
	const normal = colors.normal ?? {};
	const select = colors.select ?? {};
	return EditorView.theme({
		"&": {
			"--hx-cursor-fg": colors.cursorFg ?? "#282C34",
			"--hx-cursor": normal.cursor ?? "#7489CF",
			"--hx-cursor-primary": normal.cursorPrimary ?? "#A5BAF5",
			"--hx-sel": normal.selection ?? "#353C4D",
			"--hx-sel-primary": normal.selectionPrimary ?? "#3E4A66",
		},
		".cm-hx-select": {
			"--hx-cursor": select.cursor ?? "#C79B57",
			"--hx-cursor-primary": select.cursorPrimary ?? "#EFC283",
			"--hx-sel": select.selection ?? "#453E2E",
			"--hx-sel-primary": select.selectionPrimary ?? "#5A4B32",
		},
	});
}

export type HelixBindingContext = {
	/// the pending count prefix, 1 when none was typed
	count: number;
};

/// a host-supplied key binding: a command, a descriptor, or null to
/// unbind the built-in on that key
export type HelixBinding =
	| null
	| ((view: ViewLike) => void)
	| {
			run: (view: ViewLike, ctx: HelixBindingContext) => void;
			/// group the command's (possibly async) edits as one undo step
			checkpoint?: boolean;
			/// return to normal/select mode first, like built-in minor-mode
			/// commands do (default true)
			exitMode?: boolean;
	  };

export type HelixBindings = Partial<
	Record<
		| "insert"
		| "normal"
		| "goto"
		| "match"
		| "space"
		| "view"
		| "copy"
		| "paste"
		| "pasteBefore"
		| "history",
		Record<string, HelixBinding>
	>
>;

function adaptBinding(binding: Exclude<HelixBinding, null>) {
	const descriptor = typeof binding === "function" ? { run: binding } : binding;
	const exitMode = descriptor.exitMode ?? true;
	const command = (view: ViewLike, mode: NonInsertMode) => {
		if (exitMode) {
			view.dispatch({
				effects:
					mode.type === ModeType.Normal ? MODE_EFF.NORMAL : MODE_EFF.SELECT,
			});
		}
		descriptor.run(view, { count: cmdCount(mode) });
	};
	return descriptor.checkpoint
		? { checkpoint: true as const, command }
		: command;
}

/// insert-mode commands are plain functions: checkpoint is implicit in
/// the running insert session, and exitMode defaults to false (keep
/// typing); true leaves to normal first
function adaptInsertBinding(binding: Exclude<HelixBinding, null>) {
	const descriptor = typeof binding === "function" ? { run: binding } : binding;
	return (view: ViewLike) => {
		if (descriptor.exitMode === true) {
			view.dispatch({ effects: MODE_EFF.NORMAL });
		}
		descriptor.run(view, { count: 1 });
	};
}

const helixKeymap = (options: Options) => {
	const records = helixCommandBindings(options);
	for (const [modeName, overrides] of Object.entries(options.bindings ?? {})) {
		const record = records[modeName as keyof HelixBindings];
		if (record == null || overrides == null) continue;
		for (const [key, binding] of Object.entries(overrides)) {
			if (binding === null) {
				delete record[key];
			} else {
				record[key] = (
					modeName === "insert"
						? adaptInsertBinding(binding)
						: adaptBinding(binding)
				) as (typeof record)[string];
			}
		}
	}
	let { keybindings, altKeybindingsHandler, charCommands } =
		toCodemirrorKeymap(records);
	return [
		keymap.of(keybindings),
		altKeybindingsHandler,
		...(options.imeKeys ? [imeKeysHandler(charCommands)] : []),
	];
};

function imeKeysHandler(charCommands: Map<string, Command>) {
	return EditorView.inputHandler.of((view, _from, _to, text) => {
		const mode = view.state.field(modeField);

		if (mode.type === ModeType.Insert || mode.expecting) {
			return false;
		}

		if (text.length === 0) {
			return false;
		}

		const char = text[text.length - 1];
		const command = charCommands.get(char === " " ? "Space" : char);

		command?.(view);

		return true;
	});
}

type ExternalCommand =
	| "file_picker"
	| "buffer_picker"
	| ":buffer-next"
	| ":buffer-previous";

type ExternalActionHandler = () => CommandPanelMessage | void;

export type CommandPanelMessage = {
	message: string;
	error?: boolean;
};

type ExternalCommandsDefinition = Partial<
	Record<ExternalCommand, ExternalActionHandler>
> & {
	[":buffer-close"]?: {
		handler(buffers?: string[]): void | CommandPanelMessage;
		autocomplete?: (args: string[]) => string[];
	};
	global_search?(input: string): void | CommandPanelMessage;
};

/**
 * A facet that allows to define external commands.
 */
const externalCommandsFacet = Facet.define<
	ExternalCommandsDefinition,
	ExternalCommandsDefinition
>({
	combine(values) {
		const handlers = [...values];
		handlers.reverse();

		if (process.env.NODE_ENV === "development") {
			const merged = values.reduce(
				(acc, defs) => {
					for (const key of Object.keys(defs)) {
						if (acc[key] == null) {
							acc[key] = 1;
						} else {
							acc[key]++;
						}
					}

					return acc;
				},
				{} as Record<string, number>,
			);

			const multiple = Object.entries(merged).flatMap(([key, count]) =>
				count > 1 ? [key] : [],
			);

			if (multiple.length > 0) {
				console.warn(
					`Multiple definitions found for external commands: ${multiple.join(", ")}`,
				);
			}
		}

		return handlers.reduce((acc, def) => {
			return { ...acc, ...def };
		}, {});
	},
});

export { externalCommandsFacet as externalCommands };

/**
 * Exposes the contents of a given register for external consumption
 * for e.g. reading registers in external UI elements, suck as pickers.
 *
 * The special register '+' acts like a normal registry for the purposes
 * of this function.
 */
function externalReadRegister(state: EditorState, register: string) {
	const contents = readSyncRegister(state, register);

	return contents;
}

export { externalReadRegister as readRegister };

/**
 * Allows the embedder to provide the "path" i.e. the contents of the `%` register.
 */
export const pathRegister = Facet.define<
	string | undefined,
	string | undefined
>({
	combine(values) {
		return values.at(-1);
	},
});

/**
 * A snapshot created by `snapshot()`.
 */
interface Snapshot {
	__brand: "snapshot_return_type";
}

interface PrivateSnapshot {
	registers: Record<string, Array<string | Text>>;
	registersHistory: Record<string, Array<string | Text>>;
	theme?: string;
	history?: History;
}

/**
 * Creates a snapshot of the extension state suitable to initialize
 * the extension later (see `init` and `globalInit`). Snapshots are JSON-serializable.
 *
 * If `global` is true, the snapshot only contains global state. This way
 * it is slimmer, but it is only valid for `globalInit`.
 */
export function snapshot(state: EditorState, global = false): Snapshot {
	const theme = state.field(themeField, false);

	const snapshot: PrivateSnapshot = {
		registers: state.field(registersField),
		registersHistory: state.field(registersHistoryField),
		theme: theme?.current,
		...(global
			? {}
			: {
					history: state.field(historyField),
				}),
	};

	return snapshot as any as Snapshot;
}

/**
 * Generates a list of transactions that can be dispatched to
 * another editor to ensure that its global state is synchronized
 * with `state`.
 */
export function globalStateSync(state: EditorState): TransactionSpec[] {
	const theme = state.field(themeField, false);

	const resetRegisters = yankEffect.of({
		reset: {
			values: state.field(registersField),
			history: state.field(registersHistoryField),
		},
	});

	return [
		{
			effects: theme
				? [
						resetRegisters,
						themeEffect.of(theme.current),
						themeCompartment.reconfigure(themeCompartment.get(state)!),
					]
				: resetRegisters,
		},
	];
}

/**
 * A facet to define typable commands. No effort is made to prevent overrides,
 * collisions, etc.
 */
export const commands = Facet.define<TypableCommand[], TypableCommand[]>({
	combine(commands) {
		const combined = commands.flat();

		return combined.sort((cmdA, cmdB) =>
			cmdA.name < cmdB.name ? -1 : cmdA.name > cmdB.name ? 1 : 0,
		);
	},
});

const exportedResetMode: StateEffect<any> = MODE_EFF.NORMAL;

/**
 * An effect to reset the mode of an editor.
 */
export { exportedResetMode as resetMode };

export { paste, type ViewLike } from "./commands";

export type HelixMajorMode = "normal" | "insert" | "select";

export type HelixModeInfo = {
	major: HelixMajorMode;
	/**
	 * Label of the active minor mode (or pending character input, like `f`);
	 * null when none is active, and always null in insert mode.
	 */
	minor: string | null;
};

export function helixModeInfo(state: EditorState): HelixModeInfo | null {
	const mode = state.field(modeField, false);

	if (mode == null) {
		return null;
	}

	const major: HelixMajorMode =
		mode.type === ModeType.Insert
			? "insert"
			: mode.type === ModeType.Select
				? "select"
				: "normal";

	return { major, minor: minorModeLabel(mode) };
}

function minorModeLabel(mode: ModeState): string | null {
	if (mode.type === ModeType.Insert) {
		return null;
	}

	if (mode.expecting) {
		return mode.expecting.minor;
	}

	switch (mode.minor) {
		case MinorMode.Normal:
			return null;
		case MinorMode.Goto:
			return "goto";
		case MinorMode.Match:
			return "match";
		case MinorMode.Space:
			return "space";
		case MinorMode.LeftBracket:
			return "[";
		case MinorMode.RightBracket:
			return "]";
		case MinorMode.View:
			return "view";
		case MinorMode.Copy:
			return "copy";
		case MinorMode.Paste:
			return "paste";
		case MinorMode.PasteBefore:
			return "paste before";
		case MinorMode.History:
			return "history";
		default:
			return null;
	}
}

/**
 * Switches to a major mode from external UI (like a mobile mode bar),
 * using the same transitions as the `i` / `Escape` / `v` keybindings.
 * Switching to "normal" also leaves any active minor mode.
 */
export function helixSetMajorMode(view: EditorView, major: HelixMajorMode) {
	const mode = view.state.field(modeField, false);

	if (mode == null) {
		return;
	}

	if (major === "insert") {
		if (mode.type === ModeType.Insert) {
			return;
		}

		view.dispatch(commitToHistory(view, true), {
			effects: MODE_EFF.INSERT,
			selection: mapSel(view.state.selection, (range) =>
				EditorSelection.range(range.from, range.from),
			),
		});

		return;
	}

	const effect = major === "select" ? MODE_EFF.SELECT : MODE_EFF.NORMAL;

	if (mode.type === ModeType.Insert) {
		view.dispatch({
			effects: [
				effect,
				historyEffect.of({ type: "commit", state: view.state }),
			],
			selection: mapSel(view.state.selection, (range) =>
				range.empty ? internalSelToCM(range, view.state.doc) : range,
			),
		});

		return;
	}

	view.dispatch({ effects: effect });
}

/**
 * A command that can be typed in command mode `:`.
 */
export interface TypableCommand {
	name: string;
	aliases?: string[];
	help: string;

	autocomplete?: (args: string[]) => string[];

	/**
	 * The handler for the command. The return type can specify a message,
	 * and qualify it as an error if desired.
	 */
	// TODO: offer a way to influence edits history
	// TODO: offer way to make command interactive as the user types (e.g. `:g`)
	handler(view: EditorView, args: any[]): CommandPanelMessage | void;
}

export interface Options {
	config?: Config;

	/**
	 * Themes accessible from the `:theme` command.
	 */
	themes?: Array<{
		name: string;
		extension: Extension | (() => Promise<Extension>);
		dark?: boolean;
	}>;

	/**
	 * Whether to include the `drawSelection` extension. Defaults to `true`.
	 * Set to `false` if you want to provide your own `drawSelection`
	 * configuration or your CodeMirror environment already includes drawSelection
	 * (e.g. Obsidian).
	 */
	drawSelection?: boolean;

	/**
	 * If provided, sets the extension initial state from a previous state, or a snapshot
	 * created by `snapshot()`.
	 */
	init?: EditorState | Snapshot;

	/**
	 * Like `init`, but it will only restore global state that should be shared between different "tabs".
	 * For instance, registers are global state, while undo/redo history is not.
	 */
	globalInit?: EditorState | Snapshot;
	/// opens the link under pos, however the host defines links
	openLink?: (pos: number, state: EditorState) => void;
	/// how the "+" register reads the system clipboard
	readClipboardText?: () => Promise<string>;
	/// per-mode key overrides, merged over the built-ins (null unbinds)
	bindings?: HelixBindings;
	/// while true, the async block-cursor widening is held off (retried
	/// every 50ms); lets hosts protect e.g. pending completion queries,
	/// which die on any non-typing selection change
	deferSelectionWidening?: (state: EditorState) => boolean;
	/// the built-in mode-distinguishing cursor/selection colors; an
	/// object overrides individual colors, false omits them entirely
	modeColors?: HelixModeColors | false;
	/// scrolloff: how far scrolling keeps the cursor from the editor's
	/// edges, in pixels (number for both axes, or per axis). Defaults
	/// to { x: 0, y: 100 }; false falls back to codemirror's 5px
	scrollMargin?: number | { x: number; y: number } | false;

	/**
	 * Interpret characters typed through an IME as key commands in
	 * non-insert modes.
	 */
	imeKeys?: boolean;

	copySelection?: {
		rich?: (view: EditorView) => void;
		html?: (view: EditorView) => void;
		markdown?: (view: EditorView) => void;
	};

	pasteSelection?: {
		rich?: (view: ViewLike) => void;
		html?: (view: ViewLike) => void;
		markdown?: (view: ViewLike) => void;
	};

	insertSnippet?: (view: ViewLike, before: boolean) => void;

	history?: (action: HistoryAction) => void;
}

export type HistoryAction =
	| "toggle"
	| "next"
	| "previous"
	| "nextDay"
	| "previousDay"
	| "nextChange"
	| "previousChange"
	| "timeBefore"
	| "timeAfter"
	| "diff"
	| "diffMinus"
	| "restore";

/**
 * Editor configuration.
 * The names follow Helix's options' naming.
 */
export interface Config {
	/**
	 * If provided, it must be one of the themes provided in `Options.themes`.
	 */
	theme?: string;
	"editor.cursor-shape.insert"?: "block" | "bar";
	"editor.default-yank-register"?: string;
}

const themeFacet = Facet.define<
	(theme: { name: string; dark?: boolean }) => void
>({
	static: true,
});

/**
 * Facet that allows to listen to theme changes.
 */
export { themeFacet as themeListener };

/**
 * Changes the theme of the editor. It needs to be pre-configured
 * in `themes` (see `Options`).
 */
export { changeThemeAction as changeTheme };

function changeThemeAction(view: EditorView, theme: string) {
	const result = changeTheme(view, theme, false);

	if (result && result.error) {
		console.warn(result.message);
	}
}

function changeTheme(view: EditorView, theme: string, notify = true) {
	const { themes } = view.state.field(themeField);

	const themeObj = themes.find((themeObj) => themeObj.name === theme);

	if (!themeObj) {
		return {
			message: `'theme': Could not load theme: ${theme}`,
			error: true,
		};
	}

	const currentThemeExtensions = themeCompartment.get(view.state);

	if (
		Array.isArray(currentThemeExtensions) &&
		currentThemeExtensions.includes(themeObj.extension)
	) {
		return;
	}

	const promise =
		typeof themeObj.extension === "function"
			? themeObj.extension().catch((error) => {
					console.error(error);
					return null;
				})
			: Promise.resolve(themeObj.extension);

	promise
		.then((extension) => {
			if (!extension) {
				return;
			}

			view.dispatch({
				effects: [
					themeCompartment.reconfigure([
						extension,
						themeObj.dark ? panelTheme.dark : panelTheme.light,
					]),
					themeEffect.of(theme),
				],
			});

			if (notify) {
				view.state.facet(themeFacet).forEach((cb) => cb(themeObj));
			}
		})
		.catch((error) => {
			console.error(error);
		});
}

/**
 * The main helix extension.
 *
 * It provides Helix-like keybindings, plus two panels to emulate the statusline and the commandline.
 */
export function helix(options: Options = {}): Extension {
	const cursorShape =
		options?.config?.["editor.cursor-shape.insert"] ?? "block";

	const globalState = options.globalInit ?? options.init;

	const initialRegisters =
		globalState instanceof EditorState
			? globalState.field(registersField)
			: globalState
				? (globalState as any as PrivateSnapshot).registers
				: undefined;

	const initialHistory =
		options.init instanceof EditorState
			? options.init.field(historyField)
			: options.init
				? (options.init as any as PrivateSnapshot).history
				: undefined;

	const initialRegistersHistory =
		globalState instanceof EditorState
			? globalState.field(registersHistoryField)
			: globalState
				? (globalState as any as PrivateSnapshot).registersHistory
				: undefined;

	const initialThemeName =
		globalState instanceof EditorState
			? globalState.field(themeField, false)?.current
			: globalState
				? (globalState as any as PrivateSnapshot).theme
				: options.config?.theme;

	if (initialThemeName != null && !options.themes?.length) {
		throw new Error(
			"options.config.theme only takes effect if options.themes was provided.",
		);
	}

	const initialTheme = initialThemeName
		? options.themes?.find((theme) => theme.name === initialThemeName)
		: options.themes?.[0];

	if (initialThemeName && !initialTheme) {
		throw new Error(`Unknown theme ${initialThemeName}`);
	}

	const initialThemeExtension =
		typeof initialTheme?.extension === "function"
			? undefined
			: initialTheme?.extension;

	const themeExtensions = initialTheme
		? [
				themeField.init(() => ({
					current: initialTheme.name,
					themes: options.themes!,
				})),
			]
		: [panelTheme.light];

	if (initialThemeExtension) {
		themeExtensions.push(
			themeCompartment.of([
				initialThemeExtension,
				initialTheme!.dark ? panelTheme.dark : panelTheme.light,
			]),
		);
	} else if (initialTheme) {
		themeExtensions.push([
			themeCompartment.of([panelTheme.light]),
			ViewPlugin.define((view) => {
				changeTheme(view, initialTheme.name, false);
				return {};
			}),
		]);
	}

	return [
		...themeExtensions,
		...(options.readClipboardText
			? [clipboardTextReader.of(options.readClipboardText)]
			: []),
		// outside insert mode the document only changes through commands:
		// swallow any text the browser would insert (unbound printable
		// keys, autocorrect, dictation) ...
		Prec.lowest(
			EditorView.inputHandler.of((view, _from, _to, _text) => {
				const mode = view.state.field(modeField);
				return mode.type !== ModeType.Insert && !mode.expecting;
			}),
		),
		// ... and block native editing gestures (menu paste/cut, backspace
		// deletions, webview undo) before they mutate the contenteditable;
		// composition events stay untouched so IME key mapping still works
		Prec.lowest(
			EditorView.domEventHandlers({
				beforeinput(event, view) {
					const mode = view.state.field(modeField);
					if (mode.type === ModeType.Insert || mode.expecting) return;
					if (!view.contentDOM.contains(event.target as Node)) return;
					if (event.inputType.startsWith("insertComposition")) return;
					event.preventDefault();
					return true;
				},
			}),
		),
		EditorView.theme({
			".cm-hx-block-cursor .cm-cursor": {
				display: "none !important",
			},
			// structural rules only; colors come from the --hx-* variables
			// (helixModeColors defaults, a host theme, or plain CSS)
			".cm-hx-block-cursor .cm-hx-cursor": {
				background: "var(--hx-cursor, #ccc)",
			},
			".cm-hx-block-cursor span.cm-hx-cursor": {
				background: "var(--hx-cursor, #ccc)",
				color: "var(--hx-cursor-fg)",
			},
			".cm-hx-block-cursor .cm-hx-cursor-primary": {
				background: "var(--hx-cursor-primary, #ddd)",
			},
			".cm-hx-block-cursor span.cm-hx-cursor-primary": {
				background: "var(--hx-cursor-primary, #ddd)",
				color: "var(--hx-cursor-fg)",
			},
			// spans nested inside the anchor set their own color, which
			// beats the inherited cursor foreground
			".cm-hx-block-cursor span.cm-hx-cursor span": {
				color: "var(--hx-cursor-fg)",
			},
			// without codemirror's drawSelection the browser paints its
			// native selection color over the helix layers (and over the
			// inverted block-cursor char); retint it with the helix color
			"::selection": {
				backgroundColor: "var(--hx-sel)",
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
			"& .cm-selectionBackground": {
				background: "var(--hx-sel)",
			},
			"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
				{
					background: "var(--hx-sel)",
				},
		}),
		...(options.modeColors === false
			? []
			: [helixModeColors(options.modeColors)]),
		...(options.scrollMargin === false
			? []
			: [
					EditorView.cursorScrollMargin.of(
						options.scrollMargin ?? { x: 0, y: 100 },
					),
				]),
		endlineCursorLayer,
		panelStyles,
		...(options?.drawSelection !== false
			? [
					drawSelection({
						cursorBlinkRate: 0,
						drawRangeCursor: cursorShape === "bar",
					}),
				]
			: []),
		helixKeymap(options),
		modeField,
		initialHistory ? historyField.init(() => initialHistory) : historyField,
		lastModifiedField,
		initialRegisters
			? registersField.init(() => initialRegisters)
			: registersField,
		initialRegistersHistory
			? registersHistoryField.init(() => initialRegistersHistory)
			: registersHistoryField,
		searchFacet.compute([registersField, modeField], (state) => {
			const modeState = state.field(modeField);
			const register =
				modeState.type === ModeType.Insert ? undefined : modeState.register;
			return state.field(registersField)[register ?? "/"]?.toString();
		}),
		unhandledCommandsFilter,
		selectByClickFilter,
		expectingInputHandler,
		defaultYankRegister.of(
			options.config?.["editor.default-yank-register"] ?? `"`,
		),
		EditorState.allowMultipleSelections.of(true),
		EditorState.transactionFilter.from(syntaxHistoryField, ({ selections }) =>
			selections.length === 0
				? letThrough
				: (tr) => {
						for (const effect of tr.effects) {
							if (effect.is(syntaxHistoryEffect)) {
								return tr;
							}
						}

						return [tr, { effects: syntaxHistoryEffect.of({ type: "reset" }) }];
					},
		),
		Prec.highest(
			EditorView.decorations.compute(
				["selection", "doc", modeField],
				(state) => {
					if (
						cursorShape === "bar" &&
						state.field(modeField).type === ModeType.Insert
					) {
						return Decoration.set([]);
					}

					return drawCursorMark(state.selection, state.doc);
				},
			),
		),
		modeUpdateListener,
		showPanel.of(statusPanel),
		showPanel.of(commandPanel),
		syntaxHistoryField,
		ViewPlugin.define((view) => {
			view.scrollDOM.classList.add("cm-hx-block-cursor");
			view.scrollDOM.classList.toggle(
				"cm-hx-select",
				view.state.field(modeField).type === ModeType.Select,
			);

			fixInitialSelection(view, options);

			return {
				update(update) {
					const mode = update.state.field(modeField);
					const startMode = update.startState.field(modeField);

					const panel = getCommandPanel(view);

					if (
						(panel.hasMessage() && update.docChanged) ||
						update.selectionSet
					) {
						panel.clearMessage();
					}

					const modeChanged = !sameMode(mode, startMode);

					if (modeChanged || !sameModeState(mode, startMode)) {
						panel.showMinor(mode);
					}

					if (modeChanged && cursorShape === "bar") {
						view.scrollDOM.classList.toggle(
							"cm-hx-block-cursor",
							mode.type !== ModeType.Insert,
						);
					}

					if (modeChanged) {
						view.scrollDOM.classList.toggle(
							"cm-hx-select",
							mode.type === ModeType.Select,
						);
					}
				},
			};
		}),
		commands.of([
			{
				name: "goto",
				aliases: ["g"],
				help: "Goto line number",
				handler(view, args) {
					if (args.length === 0) {
						return { message: "Line number required", error: true };
					}

					const lineNo = Number(args[0]);

					if (!Number.isFinite(lineNo) || lineNo <= 0) {
						return { message: "Invalid line number", error: true };
					}

					const effectiveLine = Math.min(lineNo, view.state.doc.lines);

					const line = view.state.doc.line(effectiveLine);

					view.dispatch({
						selection: EditorSelection.cursor(line.from),
						scrollIntoView: true,
					});
				},
			},
			{
				name: "clipboard-yank",
				help: "Yank main selection into system clipboard",
				handler(view) {
					const selection = view.state.selection.main;

					if (!navigator.clipboard) {
						return {
							message: "Unable to yank to system clipboard",
							error: true,
						};
					}

					navigator.clipboard
						.writeText(
							view.state.doc.slice(selection.from, selection.to).toString(),
						)
						.catch((error) => {
							/* FIXME  */ console.error(error);
						});

					return { message: "Yanked main selection to + register" };
				},
			},
			{
				name: "clear-register",
				help: "Clear given register. If no argument is provided, clear all registers",
				// FIXME: autocomplete
				handler(view, args) {
					if (args.length > 1) {
						return {
							message: `Expected at most 1 argument, got ${args.length}`,
							error: true,
						};
					}

					if (args.length === 0) {
						const registers = view.state.field(registersField);

						view.dispatch({
							effects: Object.keys(registers).map((reg) =>
								yankEffect.of([reg, []]),
							),
						});
					} else {
						// FIXME: not unicode length
						if (args[0].length > 1) {
							return { message: `invalid register ${args[0]}`, error: true };
						}

						view.dispatch({
							effects: yankEffect.of([args[0], []]),
						});
					}
				},
			},
			{
				name: "echo",
				help: "Prints the given argumens to the statusline.",
				handler(_view, args) {
					return { message: args.join(" ") };
				},
			},
			...(options.themes != null && options.themes.length > 0
				? [
						{
							name: "theme",
							help: "Change the editor theme (or show the current them if none specified)",
							autocomplete([themeName, extra]) {
								if (extra) {
									return [];
								}

								return (
									options.themes?.flatMap((theme) =>
										theme.name.startsWith(themeName) ? [theme.name] : [],
									) ?? []
								);
							},
							handler(view, args) {
								if (args.length > 1) {
									return {
										message: `Expected at most 1 argument, got ${args.length}`,
										error: true,
									};
								}

								if (args.length === 0) {
									return { message: view.state.field(themeField).current };
								}

								return changeTheme(view, args[0]);
							},
						} satisfies TypableCommand,
					]
				: []),
		]),
		commands.compute([externalCommandsFacet], (state) => {
			const externalCommands = state.facet(externalCommandsFacet);

			const hardcodedCommands: Array<[ExternalCommand, string, string[]]> = [
				[":buffer-next", "Goto next buffer", ["bn", "bnext"]],
				[":buffer-previous", "Goto previous buffer", ["bp", "bprev"]],
			];

			const bufferClose = externalCommands[":buffer-close"]
				? ({
						name: "buffer-close",
						aliases: ["bc", "bclose"],
						help: "Close the current buffer",
						autocomplete: externalCommands[":buffer-close"].autocomplete,
						handler(view, args) {
							const defs = view.state.facet(externalCommandsFacet);

							return defs[":buffer-close"]?.handler(args);
						},
					} satisfies TypableCommand)
				: undefined;

			return [
				...hardcodedCommands
					.filter(([name]) => !!externalCommands[name])
					.map(([name, help, aliases]) => ({
						name: name.slice(1),
						aliases,
						help,
						handler(view: EditorView) {
							const defs = view.state.facet(externalCommandsFacet);

							return defs[name]?.();
						},
					})),
				...(bufferClose ? [bufferClose] : []),
			];
		}),
	];
}

function commandPanel(view: EditorView) {
	return new CommandPanel(view, commands, (mode) => startSearch(view, mode));
}

function getCommandPanel(view: EditorView) {
	return getPanel(view, commandPanel) as CommandPanel;
}

function toExternalMode(mode: ModeState) {
	switch (mode.type) {
		case ModeType.Normal:
			return "NOR";
		case ModeType.Select:
			return "SEL";
		case ModeType.Insert:
			return "INS";
	}
}

function commitToHistory(view: EditorView, temp = false) {
	return {
		effects: historyEffect.of({
			type: "add",
			state: view.state,
			temp,
		}),
	};
}

function showSearchError(view: EditorView, query: SearchQuery) {
	let message = "";

	try {
		query.getCursor(view.state);
	} catch (error: any) {
		message = error?.message;
	}

	getCommandPanel(view).showError(
		`Invalid regex /${query.search}/: ${message}`,
	);
}

function resetScroll(view: EditorView, effect: StateEffect<any>) {
	requestAnimationFrame(() =>
		requestAnimationFrame(() => {
			view.dispatch({ effects: effect });
		}),
	);
}

function fixInitialSelection(view: EditorView, options: Options) {
	if (view.state.doc.length === 0) {
		return;
	}

	const empty = view.state.selection.ranges.some((range) => range.empty);

	if (!empty) {
		return;
	}

	const widen = () => {
		// a host can hold the widening off while a selection-set
		// transaction would disturb it (e.g. a pending completion query,
		// which @codemirror/autocomplete cancels on any non-typing
		// selection change)
		if (view.state.field(modeField).type === ModeType.Insert) {
			return;
		}
		if (options.deferSelectionWidening?.(view.state)) {
			setTimeout(widen, 50);
			return;
		}
		const empty = view.state.selection.ranges.some((range) => range.empty);

		if (!empty) {
			return;
		}

		const ranges = view.state.selection.ranges.map((range) => {
			if (!range.empty) {
				return range;
			}

			return internalSelToCM(range, view.state.doc);
		});

		view.dispatch({
			selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
			// annotated so consumers treat the widening as an ordinary
			// selection move: un-annotated selection transactions make
			// @codemirror/autocomplete drop ACTIVE results it could map
			userEvent: "select",
		});
	};
	setTimeout(widen);
}

function escapeRegex(text: string) {
	return text.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&").replace(/-/g, "\\x2d");
}
