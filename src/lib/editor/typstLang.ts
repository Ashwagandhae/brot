import {
	defineLanguageFacet,
	Language,
	LanguageSupport,
} from "@codemirror/language";
import { TypstParser } from "./typstParser";
import { typstHighlight } from "./typstHighlight";
import { EditorState, Prec } from "@codemirror/state";

export async function typst(): Promise<LanguageSupport> {
	const parser = await TypstParser.create(typstHighlight);
	const updateListener = parser.updateListener();

	const data = defineLanguageFacet();
	return new LanguageSupport(
		// highest precedence: the edit-sync field must update BEFORE the
		// Language's own state field, which synchronously parses during the
		// transaction and would otherwise capture a stale tree
		new Language(data, parser, [Prec.highest(updateListener)], "typst"),
		[
			EditorState.languageData.of(() => [
				{
					closeBrackets: {
						brackets: ["(", "[", "{", '"', "`", "$"],
					},
					commentTokens: {
						line: "//",
						block: {
							open: "/*",
							close: "*/",
						},
					},
					wordChars: "-_",
					indentOnInput: /^\s*[[\]{}()]$/,
				},
			]),
		],
	);
}
