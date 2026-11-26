import type { EditorView } from "@codemirror/view";
import { selectionToHtml } from "./previewExtension";

/**
 * Copies the main selection to the clipboard as raw HTML text.
 */
export function copySelectionHtml(view: EditorView): void {
	(async () => {
		const res = await selectionToHtml(view);
		if (res == null || res.type !== "Ok") {
			console.error("copySelectionHtml failed", res);
			return;
		}
		await navigator.clipboard.writeText(res.value);
	})();
}

/**
 * Copies the main selection to the clipboard the way a browser copy does:
 * a `text/html` flavor for rich paste targets (Google Docs etc.) and a
 * `text/plain` flavor for text-only targets.
 */
export function copySelectionRich(view: EditorView): void {
	// build the ClipboardItem synchronously with promised contents: WebKit
	// rejects clipboard writes that start after the user gesture has
	// expired, but accepts promises resolved later
	const html = (async () => {
		const res = await selectionToHtml(view);
		if (res == null || res.type !== "Ok") {
			throw new Error("could not render selection to html");
		}
		return res.value;
	})();
	const item = new ClipboardItem({
		"text/html": html.then((h) => new Blob([h], { type: "text/html" })),
		"text/plain": html.then(
			(h) => new Blob([htmlToPlainText(h)], { type: "text/plain" }),
		),
	});
	navigator.clipboard.write([item]).catch((e) => {
		console.error("copySelectionRich failed", e);
	});
}

const BLOCK_TAGS = new Set([
	"P",
	"H1",
	"H2",
	"H3",
	"H4",
	"H5",
	"H6",
	"LI",
	"UL",
	"OL",
	"DIV",
	"BLOCKQUOTE",
	"PRE",
	"TR",
	"TABLE",
	"FIGURE",
	"SECTION",
	"ARTICLE",
]);

/**
 * The text/plain fallback for rich copies: textContent, but with block
 * boundaries turned into newlines so headings and paragraphs don't glue.
 */
export function htmlToPlainText(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const out: string[] = [];
	const walk = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			out.push(node.textContent ?? "");
			return;
		}
		if (!(node instanceof Element)) return;
		if (node.tagName === "BR") {
			out.push("\n");
			return;
		}
		for (const child of node.childNodes) walk(child);
		if (BLOCK_TAGS.has(node.tagName)) out.push("\n");
	};
	walk(doc.body);
	return out
		.join("")
		.replace(/\n{3,}/g, "\n\n")
		.trimEnd();
}
