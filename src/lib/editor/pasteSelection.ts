import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { paste, type ViewLike } from "broetchen-helix";
import { htmlToTypst, markdownToTypst } from "./pandoc";
import { isTauri } from "../platform";
import { msg } from "$lib/message";

/**
 * The paste commands dispatch through the helix checkpoint proxy when
 * invoked from a keybinding, so they only depend on the ViewLike shape.
 */
export type PasteTarget = ViewLike;

function insertAsPaste(view: PasteTarget, text: string) {
	// helix `p` semantics: insert after the selection, select the inserted
	paste(view, [text.trimEnd()], false, 1);
}

// in the tauri webview, navigator.clipboard reads make webkit show its
// little DOM paste-permission button; go through the backend instead
async function readClipboardText(): Promise<string> {
	try {
		const text = isTauri()
			? await readText()
			: await navigator.clipboard?.readText();
		return text ?? "";
	} catch {
		// an empty or unreadable clipboard rejects; treat it as empty
		return "";
	}
}

async function readClipboardHtml(): Promise<string | null> {
	if (isTauri()) {
		// the clipboard plugin has no html read, so the backend reads the
		// pasteboard's html flavor itself
		return (await msg("getClipboardHtml")) ?? null;
	}
	const items = (await navigator.clipboard?.read?.()) ?? [];
	for (const item of items) {
		if (item.types.includes("text/html")) {
			return await (await item.getType("text/html")).text();
		}
	}
	return null;
}

/**
 * Pastes the clipboard's rich (`text/html`) flavor as typst; falls back
 * to inserting the plain text verbatim, like a normal paste.
 */
export function pasteRich(view: PasteTarget): void {
	(async () => {
		const html = await readClipboardHtml();
		if (html != null && html !== "") {
			insertAsPaste(view, await htmlToTypst(html));
			return;
		}
		const text = await readClipboardText();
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
		const html = await readClipboardText();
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
		const markdown = await readClipboardText();
		if (markdown === "") return;
		insertAsPaste(view, await markdownToTypst(markdown));
	})().catch((e) => {
		console.error("pasteMarkdown failed", e);
	});
}
