import type { EditorView } from "@codemirror/view";
import { selectionToHtml } from "./previewExtension";
import { htmlToMarkdown } from "./pandoc";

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

export function copySelectionRich(view: EditorView): void {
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

export function copySelectionMarkdown(view: EditorView): void {
	const markdown = (async () => {
		const res = await selectionToHtml(view);
		if (res == null || res.type !== "Ok") {
			throw new Error("could not render selection to html");
		}
		return await htmlToMarkdown(res.value);
	})();
	const item = new ClipboardItem({
		"text/plain": markdown.then((m) => new Blob([m], { type: "text/plain" })),
	});
	navigator.clipboard.write([item]).catch((e) => {
		console.error("copySelectionMarkdown failed", e);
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
