import { parseMixed, type Parser } from "@lezer/common";
import { LanguageDescription, ParseContext } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { parser as pyParser } from "@lezer/python";
import { parser as jsParser } from "@lezer/javascript";
// @ts-ignore
import { parser as tomlParser } from "lezer-toml";

// bundled parsers highlight immediately; everything else lazy-loads
// from the language-data registry on first use
const eagerParsers: Partial<Record<string, Parser>> = {
	python: pyParser,
	py: pyParser,
	javascript: jsParser,
	js: jsParser,
	toml: tomlParser,
};

function resolveParser(name: string): Parser | null {
	const eager = eagerParsers[name];
	if (eager) return eager;
	const description = LanguageDescription.matchLanguageName(
		languages,
		name,
		true,
	);
	if (description == null) return null;
	if (description.support) return description.support.language.parser;
	return ParseContext.getSkippingParser(description.load());
}

/// mounts embedded language parses onto fenced raw blocks as overlays
export const typstMixedParse = parseMixed((node, input) => {
	if (node.name !== "Raw") return null;
	const raw = node.node;
	const opening = raw.firstChild;
	if (opening?.name !== "RawDelim" || opening.to - opening.from < 3) {
		return null;
	}
	const lang = raw.getChild("RawLang");
	if (lang == null) return null;
	const parser = resolveParser(input.read(lang.from, lang.to));
	if (parser == null) return null;
	const closing = raw.lastChild;
	const to =
		closing?.name === "RawDelim" && closing.from >= lang.to
			? closing.from
			: raw.to;
	return { parser, overlay: lang.to < to ? [{ from: lang.to, to }] : [] };
});
