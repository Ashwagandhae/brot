import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/// renders the current selection to an html fragment, or null when the
/// document doesn't currently render; provided by a preview integration
/// (e.g. broetchen-typst-preview), absent otherwise
export type SelectionHtmlRenderer = (
	view: EditorView,
) => Promise<string | null>;

export const selectionHtmlRenderer = Facet.define<
	SelectionHtmlRenderer,
	SelectionHtmlRenderer | null
>({
	combine: (values) => values[0] ?? null,
});

/// the clipboard access the paste commands use; hosts with richer
/// clipboard APIs (e.g. tauri) can override
export type TypstClipboard = {
	readText(): Promise<string>;
	readHtml(): Promise<string | null>;
};

const navigatorClipboard: TypstClipboard = {
	async readText() {
		try {
			return (await navigator.clipboard?.readText()) ?? "";
		} catch {
			// an empty or unreadable clipboard rejects; treat it as empty
			return "";
		}
	},
	async readHtml() {
		const items = (await navigator.clipboard?.read?.()) ?? [];
		for (const item of items) {
			if (item.types.includes("text/html")) {
				return await (await item.getType("text/html")).text();
			}
		}
		return null;
	},
};

export const typstClipboard = Facet.define<TypstClipboard, TypstClipboard>({
	combine: (values) => values[0] ?? navigatorClipboard,
});
