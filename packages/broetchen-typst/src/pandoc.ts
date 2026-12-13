/// <reference path="./pandoc-wasm.d.ts" />
// shared pandoc-wasm loading and the typst conversions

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

async function pandocConvert(
	options: Record<string, unknown>,
	input: string,
	filter: string,
): Promise<string> {
	const convert = await getPandoc();
	const result = await convert(
		{ ...options, wrap: "none", filters: ["brot.lua"] },
		input,
		{ "brot.lua": filter },
	);
	if (result.stderr) {
		console.warn("pandoc:", result.stderr);
	}
	return result.stdout;
}

const COPY_FILTER = `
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

export async function htmlToMarkdown(html: string): Promise<string> {
	return await pandocConvert(
		{ from: "html", to: MARKDOWN_TARGET },
		html,
		COPY_FILTER,
	);
}

const PASTE_FILTER = `
-- fix-ups for pasting html/markdown as human-looking typst

-- pass 1: raw html blocks embedded in markdown (tables, mostly) become
-- real AST elements so pass 2 and the typst writer can handle them
local convert_html = {
  RawBlock = function(raw)
    if raw.format == "html" and raw.text:match("^%s*<table") then
      return pandoc.read(raw.text, "html").blocks
    end
  end,
}

-- pass 2: everything else

local filter_CodeBlock = function(el)
  local lang = el.attributes["data-lang"]
  if lang and lang ~= "" and #el.classes == 0 then
    el.classes = { lang }
    el.attributes["data-lang"] = nil
    return el
  end
end

local filter_Div = function(el)
  if el.attributes["role"] == "heading" then
    local lvl = tonumber(el.attributes["aria-level"]) or 7
    return pandoc.Header(lvl, pandoc.utils.blocks_to_inlines(el.content))
  end
  return el.content
end

local filter_Span = function(el)
  local style = el.attributes["style"] or ""
  if style:match("text%-decoration:%s*underline") or el.classes:includes("underline") then
    return pandoc.Underline(el.content)
  end
end

-- the typst writer emits #strong[...] and #emph[...]; use the markup
-- shorthands a person would write
local filter_Strong = function(el)
  if #el.content == 0 then return {} end
  return pandoc.Inlines{pandoc.RawInline("typst", "*")} .. el.content .. pandoc.Inlines{pandoc.RawInline("typst", "*")}
end

local filter_Emph = function(el)
  if #el.content == 0 then return {} end
  return pandoc.Inlines{pandoc.RawInline("typst", "_")} .. el.content .. pandoc.Inlines{pandoc.RawInline("typst", "_")}
end

-- bare links stay bare urls (typst autolinks them); also avoids the
-- writer escaping // in plain text urls
local filter_Link = function(el)
  local text = pandoc.utils.stringify(el.content)
  if text == "" or text == el.target then
    return pandoc.RawInline("typst", el.target)
  end
end

-- #horizontalrule only exists in pandoc's typst template
local filter_HorizontalRule = function()
  return pandoc.RawBlock("typst", "#line(length: 100%)")
end

-- suppress the #figure(align(center)[...], kind: table) wrapper and the
-- align/hline boilerplate the writer adds to every table
local filter_Table = function(el)
  el.classes:insert("typst:no-figure")
  local rendered = pandoc.write(pandoc.Pandoc({ el }), "typst")
  rendered = rendered:gsub("\\n%s*align: %([^\\n]*%),", "")
  rendered = rendered:gsub("\\n%s*table%.hline%(%),", "")
  return pandoc.RawBlock("typst", rendered)
end

local filter_Pandoc = function(doc)
  local has_h1 = false
  doc.blocks:walk({
    Header = function(el)
      if el.level == 1 then has_h1 = true end
    end,
  })
  doc.blocks = doc.blocks:walk({
    Header = function(el)
      local lvl = el.level
      -- html from typst reserves h1 for the title, so content starts at
      -- h2; when nothing claims h1, shift back so h2 becomes typst's =
      if not has_h1 then lvl = lvl - 1 end
      el.level = math.max(1, math.min(lvl, 6))
      el.attr = pandoc.Attr()
      return el
    end,
  })
  return doc
end

-- markdown carries underline as raw <u>...</u> html, which the typst
-- writer would otherwise drop; pair the tags back into Underline
local filter_Inlines = function(lst)
  local out = pandoc.Inlines{}
  local i = 1
  while i <= #lst do
    local el = lst[i]
    if el.t == "RawInline" and el.format == "html" and el.text == "<u>" then
      local inner = pandoc.Inlines{}
      local close = nil
      local j = i + 1
      while j <= #lst do
        local e2 = lst[j]
        if e2.t == "RawInline" and e2.format == "html" and e2.text == "</u>" then
          close = j
          break
        end
        inner:insert(e2)
        j = j + 1
      end
      if close then
        out:insert(pandoc.Underline(inner))
        i = close + 1
      else
        out:insert(el)
        i = i + 1
      end
    else
      out:insert(el)
      i = i + 1
    end
  end
  return out
end

return {
  convert_html,
  {
    CodeBlock = filter_CodeBlock,
    Div = filter_Div,
    Span = filter_Span,
    Strong = filter_Strong,
    Emph = filter_Emph,
    Link = filter_Link,
    HorizontalRule = filter_HorizontalRule,
    Table = filter_Table,
    Inlines = filter_Inlines,
    Pandoc = filter_Pandoc,
  },
}
`;

const IDENTITY_FILTER = `return {}`;

/// typst -> html without a daemon: pandoc's typst reader covers the
/// markup subset (headings, emphasis, lists, raw, links, tables); it
/// does not evaluate scripting, which a compiling previewer does
export async function typstToHtml(typst: string): Promise<string> {
	return await pandocConvert(
		{ from: "typst", to: "html" },
		typst,
		IDENTITY_FILTER,
	);
}

export async function typstToMarkdown(typst: string): Promise<string> {
	return await pandocConvert(
		{ from: "typst", to: MARKDOWN_TARGET },
		typst,
		IDENTITY_FILTER,
	);
}

export async function htmlToTypst(html: string): Promise<string> {
	return await pandocConvert(
		{ from: "html+smart", to: "typst" },
		html,
		PASTE_FILTER,
	);
}

export async function markdownToTypst(markdown: string): Promise<string> {
	return await pandocConvert(
		{
			from: "gfm-gfm_auto_identifiers+tex_math_dollars+smart",
			to: "typst",
		},
		markdown,
		PASTE_FILTER,
	);
}
