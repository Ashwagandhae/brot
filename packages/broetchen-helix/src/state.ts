/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org.
 * Modified by Julian Bauer in 2026.
 */
import {
	Compartment,
	type EditorSelection,
	type EditorState,
	type Extension,
	Facet,
	StateEffect,
	StateField,
	type Text,
	type Transaction,
	type TransactionSpec,
} from "@codemirror/state";
import {
	MinorMode,
	type ModeState,
	ModeType,
	type NonInsertMode,
} from "./entities";
import { pathRegister } from "./lib";

/// how the "+" register reads the system clipboard; hosts with richer
/// clipboard access (e.g. tauri) override via the helix() option
export const clipboardTextReader = Facet.define<
	() => Promise<string>,
	() => Promise<string>
>({
	combine: (values) =>
		values[0] ?? (async () => (await navigator.clipboard?.readText()) ?? ""),
});

export const modeEffect = StateEffect.define<ModeState>();

export const modeField = StateField.define<ModeState>({
	create() {
		return { type: ModeType.Normal, minor: MinorMode.Normal };
	},
	update(mode, tr) {
		for (const effect of tr.effects) {
			if (effect.is(modeEffect)) {
				mode = effect.value;
			}
		}

		return mode;
	},
});

export function resetMode(
	mode: NonInsertMode,
	override?: Partial<NonInsertMode>,
) {
	return modeEffect.of({ type: mode.type, minor: mode.minor, ...override });
}

export function overwriteMode(
	mode: NonInsertMode,
	override?: Partial<NonInsertMode>,
) {
	return modeEffect.of({ ...mode, ...override });
}

export function sameMode(mode: ModeState, otherMode: ModeState) {
	return (
		mode.type === otherMode.type &&
		(mode as any).minor === (otherMode as any).minor
	);
}

export function sameModeState(mode: ModeState, otherMode: ModeState) {
	return (
		sameMode(mode, otherMode) &&
		(mode as any).count === (otherMode as any).count &&
		(mode as any).register === (otherMode as any).register &&
		(mode as any).expecting === (otherMode as any).expecting
	);
}

export function modeStatus(mode: ModeState) {
	let result = "";

	if (mode.type !== ModeType.Insert) {
		if (mode.count) {
			result += mode.count;
		}

		result += minorModeStr(mode.minor);
	}

	if (mode.expecting) {
		result += mode.expecting.minor;
	}

	return result;
}

function minorModeStr(minor: MinorMode) {
	switch (minor) {
		case MinorMode.Normal:
			return "";
		case MinorMode.Goto:
			return "g";
		case MinorMode.Match:
			return "m";
		case MinorMode.Space:
			return "<space>";
		case MinorMode.LeftBracket:
			return "[";
		case MinorMode.RightBracket:
			return "]";
		case MinorMode.View:
			return "z";
		case MinorMode.Copy:
			return "⌘y";
		case MinorMode.Paste:
			return "⌘p";
		case MinorMode.PasteBefore:
			return "⌘P";
		case MinorMode.History:
			return "H";
		default: {
			if (process.env.NODE_ENV === "development") {
				throw new Error("Unexpected mode");
			}
		}
	}
}

export const yankEffect = StateEffect.define<
	| [string, Array<string | Text>]
	| {
			reset: {
				values: Record<string, Array<string | Text>>;
				history: Record<string, Array<string | Text>>;
			};
	  }
>();

// FIXME: handle '+'
export async function readRegister(
	state: EditorState,
	callback: (contents?: Array<string | Text>) => void,
	register?: string,
) {
	switch (register) {
		case "+": {
			const yanked = readSyncRegister(state, "+");

			const copied = await state.facet(clipboardTextReader)();

			if (yanked?.map((yank) => yank.toString()).join("\n") === copied) {
				callback(yanked);

				return;
			}

			callback([copied]);

			return;
		}
		default: {
			callback(readSyncRegister(state, register));
			return;
		}
	}
}

export function readSyncRegister(state: EditorState, register?: string) {
	register ??= state.facet(defaultYankRegister);

	switch (register) {
		case "#": {
			return state.selection.ranges.map((_, i) => String(i + 1));
		}
		case "_": {
			return [];
		}
		case ".": {
			return state.selection.ranges.map((range) =>
				state.sliceDoc(range.from, range.to),
			);
		}
		case "%": {
			const path = state.facet(pathRegister);

			return path != null ? [path] : [];
		}
		default: {
			return state.field(registersField)[register] as
				| Array<string | Text>
				| undefined;
		}
	}
}

export const registersField = StateField.define<
	Record<string, Array<string | Text>>
>({
	create() {
		return {};
	},
	update(registers, tr) {
		for (const effect of tr.effects) {
			if (effect.is(yankEffect)) {
				if (!Array.isArray(effect.value)) {
					registers = effect.value.reset.values;

					if (process.env.NODE_ENV === "development") {
						const regs = new Set(Object.keys(registers));

						if (["_", "%", ".", "#"].some((reg) => regs.has(reg))) {
							// FIXME: we should signal an error instead
							console.error(`unexpected read-only register`);
						}
					}

					continue;
				}

				const [reg] = effect.value;
				let [, value] = effect.value;

				switch (reg) {
					case "_":
					case "%":
					case ".":
					case "#": {
						return registers;
					}

					case ":": {
						value = value.length ? [value[0]] : [];

						break;
					}
					case "+": {
						navigator.clipboard
							?.writeText(
								// FIXME: proper line ending?
								value.map((yank) => yank.toString()).join("\n"),
							)
							.catch((error) => {
								/* FIXME */ console.error(error);
							});

						break;
					}
				}

				if (value.length === 0) {
					const { [reg]: _reg, ...rest } = registers;

					registers = rest;
				} else {
					registers = { ...registers, [reg]: value };
				}
			}
		}

		return registers;
	},
});

export const registersHistoryField = StateField.define<
	Record<string, Array<string | Text>>
>({
	create() {
		return {};
	},
	update(registers, tr) {
		for (const effect of tr.effects) {
			if (effect.is(yankEffect)) {
				if (!Array.isArray(effect.value)) {
					registers = effect.value.reset.history;
					continue;
				}

				const [reg] = effect.value;
				let [, value] = effect.value;

				switch (reg) {
					case ":": {
						value = value.length ? [value[0]] : [];

						break;
					}
					case "/": {
						break;
					}

					default: {
						continue;
					}
				}

				if (value.length === 0) {
					continue;
				}

				const { [reg]: current, ...rest } = registers;

				registers = {
					[reg]: [...(current ?? []), value[0]],
					...rest,
				};
			}
		}

		return registers;
	},
});

type HistoryEffect =
	| {
			type: "move";
			offset: number;
			head?: EditorState;
	  }
	| {
			type: "add";
			state: EditorState;
			temp?: boolean;
	  }
	| {
			type: "commit";
			state: EditorState;
	  };

export const historyEffect = StateEffect.define<HistoryEffect>();

export type History = {
	checkpoints: EditorState[];
	cursor: number;
	pending: EditorState | null;
	head: EditorState | null;
};

export const historyField = StateField.define<History>({
	create() {
		return { checkpoints: [], cursor: -1, pending: null, head: null };
	},

	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(historyEffect)) {
				const effectValue = effect.value;
				switch (effectValue.type) {
					case "move": {
						const cursor = value.cursor + effectValue.offset;

						value = {
							checkpoints: value.checkpoints,
							pending: null,
							cursor,
							head: value.head ?? effectValue.head ?? null,
						};

						break;
					}
					case "add": {
						if (value.pending && effectValue.temp) {
							// an insert session is already tracked; keep its
							// checkpoint (the earlier state is the right restore
							// point) instead of corrupting the stack
							break;
						}

						const checkpoints =
							value.cursor === -1
								? value.checkpoints
								: value.checkpoints.slice(value.cursor + 1);

						value = effectValue.temp
							? {
									checkpoints: value.checkpoints,
									cursor: value.cursor,
									pending: effectValue.state,
									head: value.head,
								}
							: {
									checkpoints: [effectValue.state, ...checkpoints],
									cursor: -1,
									pending: null,
									head: null,
								};

						break;
					}
					case "commit": {
						if (!value.pending) {
							// the insert session's checkpoint was consumed (e.g.
							// undo while inserting); nothing to commit
							break;
						}

						if (effectValue.state.doc.eq(value.pending.doc)) {
							value = {
								...value,
								pending: null,
							};

							break;
						}

						const checkpoints =
							value.cursor === -1
								? value.checkpoints
								: value.checkpoints.slice(value.cursor + 1);

						value = {
							checkpoints: [value.pending!, ...checkpoints],
							cursor: -1,
							pending: null,
							head: null,
						};
						break;
					}
				}
			}
		}

		return value;
	},
});

// position of the last modification, for goto_last_modification (g.)
export const lastModifiedField = StateField.define<number | null>({
	create: () => null,

	update(value, tr) {
		if (!tr.docChanged) {
			return value;
		}

		// undo/redo replace the whole document, which says nothing about
		// where the modification actually happened; keep the old position
		if (
			tr.effects.some(
				(effect) => effect.is(historyEffect) && effect.value.type === "move",
			)
		) {
			return value == null ? null : tr.changes.mapPos(value);
		}

		let pos: number | null = null;
		tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
			// last char of the inserted text, or the deletion point
			pos = Math.max(fromB, toB - 1);
		});
		return pos ?? value;
	},
});

export const syntaxHistoryEffect = StateEffect.define<
	| {
			type: "add";
			prev: EditorSelection;
			next: EditorSelection;
	  }
	| {
			type: "move";
			offset: 1 | -1;
	  }
	| {
			type: "reset";
	  }
	| {
			type: "freeze";
			frozen?: boolean;
	  }
>();

export const syntaxHistoryField = StateField.define<
	{
		cursor: number;
		frozen: boolean;
	} & (
		| {
				selections: [];
				head: null;
		  }
		| {
				selections: [EditorSelection, ...EditorSelection[]];
				head: EditorSelection;
		  }
	)
>({
	create() {
		return { selections: [], cursor: 0, head: null, frozen: false };
	},
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(syntaxHistoryEffect)) {
				switch (effect.value.type) {
					case "freeze": {
						value = { ...value, frozen: effect.value.frozen ?? true };
						break;
					}
					case "add": {
						value = {
							selections: [...value.selections, effect.value.prev],
							cursor: value.cursor + 1,
							head: effect.value.next,
							frozen: false,
						};
						break;
					}
					case "move": {
						value = {
							...value,
							cursor: value.cursor + effect.value.offset,
						};
						break;
					}
					case "reset": {
						if (!value.frozen) {
							value = {
								frozen: false,
								selections: [],
								cursor: 0,
								head: null,
							};
						}
					}
				}
			}
		}

		return value;
	},
});

export function expandSyntaxHistory(
	state: EditorState,
	expand: (start: TransactionSpec, callback: (tr: Transaction) => void) => void,
	done: (spec: TransactionSpec) => void,
) {
	const history = state.field(syntaxHistoryField);

	if (history.cursor < history.selections.length) {
		done({
			selection:
				history.cursor === history.selections.length - 1
					? history.head!
					: history.selections[history.cursor + 1],
			effects: syntaxHistoryEffect.of({ type: "move", offset: +1 }),
		});

		return;
	}

	expand(
		{
			effects: syntaxHistoryEffect.of({ type: "freeze" }),
		},
		(tr) => {
			done(
				tr.selection?.eq(state.selection)
					? {
							effects: syntaxHistoryEffect.of({
								type: "freeze",
								frozen: false,
							}),
						}
					: {
							selection: tr.selection,
							changes: tr.changes,
							scrollIntoView: tr.scrollIntoView,
							effects: [
								...tr.effects,
								syntaxHistoryEffect.of({
									type: "add",
									prev: state.selection,
									next: tr.newSelection,
								}),
							],
						},
			);
		},
	);
}

export function undoSyntaxHistory(state: EditorState) {
	const history = state.field(syntaxHistoryField);

	if (history.cursor > 0) {
		return {
			selection: history.selections[history.cursor - 1],
			effects: syntaxHistoryEffect.of({ type: "move", offset: -1 }),
		};
	}
}

export const themeCompartment = new Compartment();
export const themeEffect = StateEffect.define<string>();
export const themeField = StateField.define<{
	current: string;
	themes: Array<{
		name: string;
		dark?: boolean;
		extension: Extension | (() => Promise<Extension>);
	}>;
}>({
	create() {
		return {} as any;
	},
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(themeEffect)) {
				value = { ...value, current: effect.value };
			}
		}

		return value;
	},
});

export const defaultYankRegister = Facet.define<string, string>({
	combine(values) {
		return values[0];
	},
});
