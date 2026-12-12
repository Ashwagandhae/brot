import { bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { EditorSelection, type StateCommand } from "@codemirror/state";
import { history } from "@codemirror/commands";
import { highlightSpecialChars, drawSelection, keymap } from "@codemirror/view";
import { Prec, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "codemirror";
import { dynamicHeadingSizes, dynamicHeadingTheme } from "./heading";
import { indentPlugin, listPlugin, listTheme } from "./list";
import { wrappingPlugin } from "./wrapping";
import { helixSelectionLayers } from "broetchen-helix";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { isTauri } from "../platform";
import { openLink } from "./inlineMarkup";
import { tagHighlight } from "./tagHighlight";
import { typst } from "./typstLang";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { defaultKeymap } from "@codemirror/commands";
import {
	previewTheme,
	previewTooltipField,
	previewDecorationPlugin,
} from "./previewRender";
import { previewStateField, updateSourcePlugin } from "./previewExtension";
import {
	clickableLinkHandler,
	inlineMarkupPlugin,
	inlineMarkupTheme,
} from "./inlineMarkup";
import { closeBrackets } from "@codemirror/autocomplete";
import { theme } from "./theme";
import { diagnosticCursorTooltip, previewLinter } from "./previewLinter";
import {
	copySelectionHtml,
	copySelectionMarkdown,
	copySelectionRich,
} from "./copySelection";
import { pasteHtml, pasteMarkdown, pasteRich } from "./pasteSelection";
import { syntaxNodeFoldService } from "./fold";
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
