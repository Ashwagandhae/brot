import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "codemirror";
import type { SnippetEval } from "../../src-tauri/bindings/SnippetEval";
import type { SnippetInfo } from "../../src-tauri/bindings/SnippetInfo";
import type { SnippetTitle } from "../../src-tauri/bindings/SnippetTitle";
import type { ArgType } from "./actions";
import { parsers, type ArgTypesMap } from "./arg";
import { htmlToPlainText } from "./editor/copySelection";
import { msg } from "./message";
import { isTauri } from "./platform";
import type { PromptArg } from "./promptArg";

/// what differs between the runs of one snippet invocation
export type SnippetRunContext = {
	selectionText: string;
};

/// enough of an editor to insert into: a real view or a helix
/// checkpoint proxy
export type SnippetView = Pick<EditorView, "state" | "dispatch">;

/// a $-prefixed argument the app fills in itself; extend by adding entries
type SpecialArg = {
	/// shared args resolve once per invocation, run args once per selection
	scope: "shared" | "run";
	resolve: (ctx: SnippetRunContext) => Promise<unknown> | unknown;
};

const specialArgs: Record<string, SpecialArg> = {
	$location: {
		scope: "shared",
		resolve: async () => {
			const position = await msg("getLocation");
			if (position == null) throw new Error("location unavailable");
			return position;
		},
	},
	$clipboard: {
		scope: "shared",
		resolve: async () =>
			isTauri() ? await readText() : await navigator.clipboard.readText(),
	},
	$selection: {
		scope: "run",
		resolve: (ctx) => ctx.selectionText,
	},
};

/// non-special arg values go to typst as JSON
function argValueToJson(argType: ArgType, value: unknown): unknown {
	switch (argType) {
		case "url":
			return (value as URL).toString();
		case "selection": {
			const { from, to } = value as ArgTypesMap["selection"];
			return [from, to];
		}
		default:
			return value;
	}
}

/// resolves the declared args: specials lazily (only when declared, shared
/// ones once), everything else by prompting the user once for all runs.
/// Returns a per-run materializer, or null when the user cancelled.
export async function resolveArgs(
	argNames: string[],
	prompt: PromptArg,
): Promise<((ctx: SnippetRunContext) => string[]) | null> {
	const slots: ((ctx: SnippetRunContext) => unknown)[] = [];
	for (const name of argNames) {
		const special = specialArgs[name];
		if (special != null) {
			if (special.scope === "shared") {
				const value = await special.resolve({ selectionText: "" });
				slots.push(() => value);
			} else {
				slots.push((ctx) => special.resolve(ctx));
			}
		} else if (name in parsers) {
			const value = await prompt(name as ArgType);
			if (value == null) return null;
			const json = argValueToJson(name as ArgType, value);
			slots.push(() => json);
		} else {
			throw new Error(`unknown snippet argument "${name}"`);
		}
	}
	return (ctx) => slots.map((slot) => JSON.stringify(slot(ctx)));
}

export type SnippetMaterialized = {
	title: SnippetTitle;
	text: string;
	/// present for content snippets, which also go to the clipboard as
	/// rich text
	html: string | null;
	/// relative to the start of text
	selection: { from: number; to: number } | null;
};

export function materializeEval(evaluated: SnippetEval): SnippetMaterialized {
	const html = evaluated.output.type === "html" ? evaluated.output.value : null;
	const text =
		evaluated.output.type === "text"
			? evaluated.output.value
			: htmlToPlainText(evaluated.output.value);
	let selection = null;
	if (evaluated.selection != null) {
		const [start, end] = evaluated.selection;
		selection = {
			from: Math.min(start, text.length),
			to: Math.min(end ?? start + 1, text.length),
		};
	}
	return { title: evaluated.title, text, html, selection };
}

export async function evaluateSnippet(
	path: string,
	args: string[],
	titleArgs: string[] | null = null,
): Promise<SnippetMaterialized> {
	return materializeEval(
		await msg("evaluateSnippet", { path, args, titleArgs }),
	);
}

export async function findSnippet(path: string): Promise<SnippetInfo> {
	const snippets = await msg("getSnippets");
	const info = snippets.find((snippet) => snippet.path === path);
	if (info == null) throw new Error(`no snippet at ${path}`);
	return info;
}

/// replaces each target range with its run's text in one transaction;
/// selections land on the snippet-specified range, else the whole
/// insertion (or a cursor at its end with cursorOnly, for keyword
/// expansion while typing)
export function insertSnippetResults(
	view: SnippetView,
	targets: readonly { from: number; to: number }[],
	results: readonly SnippetMaterialized[],
	{ cursorOnly = false } = {},
) {
	let offset = 0;
	const ranges = targets.map((target, i) => {
		const start = target.from + offset;
		const { text, selection } = results[i];
		offset += text.length - (target.to - target.from);
		if (selection != null) {
			return EditorSelection.range(
				start + selection.from,
				start + selection.to,
			);
		}
		if (cursorOnly) {
			return EditorSelection.cursor(start + text.length);
		}
		return EditorSelection.range(start, start + text.length);
	});
	view.dispatch({
		changes: targets.map((target, i) => ({
			from: target.from,
			to: target.to,
			insert: results[i].text,
		})),
		selection: EditorSelection.create(
			ranges,
			Math.min(view.state.selection.mainIndex, ranges.length - 1),
		),
	});
}

/// the shared pipeline: resolve args once, evaluate per target, insert.
/// Targets must be sorted and non-overlapping.
export async function runSnippetInEditor(
	view: SnippetView,
	info: SnippetInfo,
	targets: readonly { from: number; to: number }[],
	contexts: readonly SnippetRunContext[],
	prompt: PromptArg,
	options: { cursorOnly?: boolean } = {},
): Promise<void> {
	const startDoc = view.state.doc;
	const argsFor = await resolveArgs(info.argNames, prompt);
	if (argsFor == null) return;
	const results: SnippetMaterialized[] = [];
	for (const ctx of contexts) {
		results.push(await evaluateSnippet(info.path, argsFor(ctx)));
	}
	if (view.state.doc !== startDoc) {
		throw new Error("note changed while the snippet ran");
	}
	insertSnippetResults(view, targets, results, options);
	// recency for the insert picker's ordering
	msg("markSnippetUsed", { path: info.path, usage: "insert" }).catch(() => {});
}

/// evaluates a snippet for a new note, resolving the lazy title
/// generator (and prompting for its args) only here; null when cancelled
export async function evaluateSnippetForNote(
	snippetPath: string,
	prompt: PromptArg,
): Promise<{
	text: string;
	title: string | null;
	selection: { from: number; to: number };
} | null> {
	const info = await findSnippet(snippetPath);
	const argsFor = await resolveArgs(info.argNames, prompt);
	if (argsFor == null) return null;
	const ctx = { selectionText: "" };
	let result = await evaluateSnippet(snippetPath, argsFor(ctx));
	if (result.title.type === "generator") {
		const titleArgsFor = await resolveArgs(result.title.argNames, prompt);
		if (titleArgsFor == null) return null;
		result = await evaluateSnippet(
			snippetPath,
			argsFor(ctx),
			titleArgsFor(ctx),
		);
	}
	return {
		text: result.text,
		title: result.title.type === "text" ? result.title.value : null,
		selection: result.selection ?? { from: 0, to: result.text.length },
	};
}

/// watches typing for snippet keywords and expands them in place
export function makeKeywordExpander(prompt: PromptArg) {
	let snippets: SnippetInfo[] = [];
	let maxKeywordLength = 0;
	let busy = false;
	msg("getSnippets").then((list) => {
		snippets = list.filter((snippet) => snippet.keyword != null);
		maxKeywordLength = Math.max(
			0,
			...snippets.map((snippet) => snippet.keyword!.length),
		);
	});

	return (view: EditorView) => {
		if (busy || snippets.length === 0) return;
		const state = view.state;
		const head = state.selection.main.head;
		const before = state.doc.sliceString(
			Math.max(0, head - maxKeywordLength),
			head,
		);
		// longest keyword ending at the cursor wins
		let match: SnippetInfo | null = null;
		for (const snippet of snippets) {
			const keyword = snippet.keyword!;
			if (!before.endsWith(keyword)) continue;
			if (match == null || keyword.length > match.keyword!.length) {
				match = snippet;
			}
		}
		if (match == null) return;
		const keyword = match.keyword!;
		// expand at every cursor that just typed the same keyword
		const targets = state.selection.ranges
			.filter(
				(range) =>
					range.empty &&
					state.doc.sliceString(range.head - keyword.length, range.head) ===
						keyword,
			)
			.map((range) => ({ from: range.head - keyword.length, to: range.head }));
		if (targets.length === 0) return;
		const contexts = targets.map(() => ({ selectionText: "" }));
		const info = match;
		busy = true;
		runSnippetInEditor(view, info, targets, contexts, prompt, {
			cursorOnly: true,
		})
			.catch((e) => console.error("keyword expansion failed", e))
			.finally(() => {
				busy = false;
			});
	};
}
