import { paste, type ViewLike } from "broetchen-helix";
import { htmlToTypst, markdownToTypst } from "./pandoc";
import { typstClipboard } from "./selectionHtml";

/**
 * The paste commands dispatch through the helix checkpoint proxy when
 * invoked from a keybinding, so they only depend on the ViewLike shape.
 */
export type PasteTarget = ViewLike;

function insertAsPaste(view: PasteTarget, text: string) {
	// helix `p` semantics: insert after the selection, select the inserted
	paste(view, [text.trimEnd()], false, 1);
}

function readClipboardText(view: PasteTarget): Promise<string> {
	return view.state.facet(typstClipboard).readText();
}

function readClipboardHtml(view: PasteTarget): Promise<string | null> {
	return view.state.facet(typstClipboard).readHtml();
}

/**
 * Pastes the clipboard's rich (`text/html`) flavor as typst; falls back
 * to inserting the plain text verbatim, like a normal paste.
 */
export function pasteRich(view: PasteTarget): void {
	(async () => {
		const html = await readClipboardHtml(view);
		if (html != null && html !== "") {
			insertAsPaste(view, await htmlToTypst(html));
			return;
		}
		const text = await readClipboardText(view);
		if (text !== "") {
			insertAsPaste(view, text);
		}
	})().catch((e) => {
		console.error("pasteRich failed", e);
	});
}

/**
 * Pastes the clipboard's plain text, treated as HTML source, as typst.
 */
export function pasteHtml(view: PasteTarget): void {
	(async () => {
		const html = await readClipboardText(view);
		if (html === "") return;
		insertAsPaste(view, await htmlToTypst(html));
	})().catch((e) => {
		console.error("pasteHtml failed", e);
	});
}

/**
 * Pastes the clipboard's plain text, treated as markdown, as typst.
 */
export function pasteMarkdown(view: PasteTarget): void {
	(async () => {
		const markdown = await readClipboardText(view);
		if (markdown === "") return;
		insertAsPaste(view, await markdownToTypst(markdown));
	})().catch((e) => {
		console.error("pasteMarkdown failed", e);
	});
}
