import { bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { EditorSelection, type StateCommand } from "@codemirror/state";
import { history } from "@codemirror/commands";
import { highlightSpecialChars, drawSelection, keymap } from "@codemirror/view";
import { Prec, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "codemirror";
import {
	typst,
	theme,
	tagHighlight,
	inlineMarkupPlugin,
	inlineMarkupTheme,
	clickableLinkHandler,
	listPlugin,
	listTheme,
	indentPlugin,
	dynamicHeadingSizes,
	dynamicHeadingTheme,
	syntaxNodeFoldService,
	wrappingPlugin,
	openLink,
	copySelectionHtml,
	copySelectionRich,
	copySelectionMarkdown,
	pasteRich,
	pasteHtml,
	pasteMarkdown,
	typstClipboard,
} from "broetchen-typst";
import { helixSelectionLayers } from "broetchen-helix";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { isTauri } from "../platform";
import { msg } from "../message";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { defaultKeymap } from "@codemirror/commands";
import { closeBrackets } from "@codemirror/autocomplete";
import {
	previewTheme,
	previewTooltipField,
	previewDecorationPlugin,
} from "./previewRender";
import { previewStateField, updateSourcePlugin } from "./previewExtension";
import { diagnosticCursorTooltip, previewLinter } from "./previewLinter";
import {
	helix,
	helixModeInfo,
	commands,
	type HistoryAction,
	type TypableCommand,
	type ViewLike,
} from "broetchen-helix";

export type Options = {
	helix: boolean;
	imeKeys?: boolean;
	linkHandler: (url: string) => void;
	commands?: TypableCommand[];
	history?: (action: HistoryAction) => void;
	insertSnippet?: (view: ViewLike, before: boolean) => void;
};

export function typstishLivePreview(options: Options): Extension {
	const livePreview = Prec.highest([
		syntaxHighlighting(oneDarkHighlightStyle),
		syntaxHighlighting(tagHighlight),
		theme,
		dynamicHeadingSizes,
		dynamicHeadingTheme,
		inlineMarkupTheme,
		inlineMarkupPlugin,
		clickableLinkHandler({
			linkHandler: options.linkHandler,
		}),
		listTheme,
		listPlugin,
		indentPlugin,
		wrappingPlugin,
		previewStateField,
		updateSourcePlugin,
		previewTheme,
		previewDecorationPlugin,
		previewTooltipField,
		previewLinter,
		diagnosticCursorTooltip,
	]);
	const res = [
		highlightSpecialChars(),
		history(),
		// in the tauri webview, navigator.clipboard reads make webkit show
		// its little DOM paste-permission button; go through the backend
		typstClipboard.of({
			async readText() {
				try {
					const text = isTauri()
						? await readText()
						: await navigator.clipboard?.readText();
					return text ?? "";
				} catch {
					return "";
				}
			},
			async readHtml() {
				if (isTauri()) {
					return (await msg("getClipboardHtml")) ?? null;
				}
				const items = (await navigator.clipboard?.read?.()) ?? [];
				for (const item of items) {
					if (item.types.includes("text/html")) {
						return await (await item.getType("text/html")).text();
					}
				}
				return null;
			},
		}),
		helixSelectionLayers,
		drawSelection(),
		typst(),
		EditorView.lineWrapping,
		EditorState.tabSize.of(2),
		bracketMatching(),
		closeBrackets(),
		syntaxNodeFoldService,
	];
	if (options.helix) {
		res.push(
			Prec.high([
				helix({
					config: { "editor.cursor-shape.insert": "bar" },
					drawSelection: false,
					imeKeys: options.imeKeys,
					openLink: (pos, state) => {
						if (options.linkHandler != null) {
							openLink(pos, options.linkHandler, state);
						}
					},
					readClipboardText: async () =>
						isTauri()
							? await readText()
							: ((await navigator.clipboard?.readText()) ?? ""),
					copySelection: {
						rich: copySelectionRich,
						html: copySelectionHtml,
						markdown: copySelectionMarkdown,
					},
					pasteSelection: {
						rich: pasteRich,
						html: pasteHtml,
						markdown: pasteMarkdown,
					},
					insertSnippet: options.insertSnippet,
					history: options.history,
				}),
				commands.of(options.commands ?? []),
			]),
		);
	} else {
		res.push(Prec.high(keymap.of(defaultKeymap)));
	}
	res.push(
		Prec.highest(
			keymap.of([
				{
					key: "Enter",
					run: insertNewlineContinueTypstList,
				},
			]),
		),
	);
	res.push(livePreview);
	return res;
}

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
