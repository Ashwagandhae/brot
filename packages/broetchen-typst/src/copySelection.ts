import type { EditorView } from "@codemirror/view";
import { selectionHtmlRenderer } from "./selectionHtml";
import { htmlToMarkdown } from "./pandoc";

async function renderSelection(view: EditorView): Promise<string> {
	const renderer = view.state.facet(selectionHtmlRenderer);
	if (renderer == null) {
		throw new Error("no selection html renderer configured");
	}
	const html = await renderer(view);
	if (html == null) {
		throw new Error("could not render selection to html");
	}
	return html;
}

export function copySelectionHtml(view: EditorView): void {
	(async () => {
		await navigator.clipboard.writeText(await renderSelection(view));
	})().catch((e) => {
		console.error("copySelectionHtml failed", e);
	});
}

export function copySelectionRich(view: EditorView): void {
	const html = renderSelection(view);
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
	const markdown = (async () =>
		await htmlToMarkdown(await renderSelection(view)))();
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
