import type { EditorView } from "@codemirror/view";
import { selectionToHtml } from "./previewExtension";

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

const PANDOC_FILTER = `
function CodeBlock(el)
  local lang = el.attributes["data-lang"]
  if lang and lang ~= "" and #el.classes == 0 then
    el.classes = { lang }
    el.attributes["data-lang"] = nil
    return el
  end
end

-- shift h2 back to h1
function Header(el)
  el.level = math.max(el.level - 1, 1)
  return el
end

function Div(el)
	-- fix headings too deep
  if el.attributes["role"] == "heading" then
    local lvl = tonumber(el.attributes["aria-level"]) or 7
    return pandoc.Header(
      math.min(lvl - 1, 6),
      pandoc.utils.blocks_to_inlines(el.content)
    )
  end
  return el.content
end

function Span(el)
  local style = el.attributes["style"] or ""
  if style:match("text%-decoration:%s*underline") then
    return pandoc.Underline(el.content)
  end
end
`;

const MARKDOWN_TARGET =
	"markdown_strict+pipe_tables+backtick_code_blocks+tex_math_dollars+strikeout";

type PandocConvert = (
	options: Record<string, unknown>,
	stdin: string | null,
	files?: Record<string, string | Blob>,
) => Promise<{ stdout: string; stderr: string }>;

let pandocPromise: Promise<PandocConvert> | null = null;

function getPandoc(): Promise<PandocConvert> {
	if (pandocPromise == null) {
		pandocPromise = (async () => {
			const [{ createPandocInstance }, { default: wasmUrl }] =
				await Promise.all([
					import("pandoc-wasm/src/core.js"),
					import("pandoc-wasm/src/pandoc.wasm?url"),
				]);
			const binary = await (await fetch(wasmUrl)).arrayBuffer();
			const instance = await createPandocInstance(binary);
			return instance.convert;
		})();
	}
	return pandocPromise;
}

export async function htmlToMarkdown(html: string): Promise<string> {
	const convert = await getPandoc();
	const result = await convert(
		{
			from: "html",
			to: MARKDOWN_TARGET,
			wrap: "none",
			filters: ["brot.lua"],
		},
		html,
		{ "brot.lua": PANDOC_FILTER },
	);
	if (result.stderr) {
		console.warn("pandoc:", result.stderr);
	}
	return result.stdout;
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
