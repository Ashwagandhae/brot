import { HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

/// atom one light companion to @codemirror/theme-one-dark's highlight
/// style, mapping the same tag set to the light palette
export const oneLightHighlightStyle = HighlightStyle.define([
	{ tag: t.keyword, color: "#a626a4" },
	{
		tag: [t.name, t.deleted, t.character, t.propertyName, t.macroName],
		color: "#e45649",
	},
	{ tag: [t.function(t.variableName), t.labelName], color: "#4078f2" },
	{ tag: [t.color, t.constant(t.name), t.standard(t.name)], color: "#986801" },
	{ tag: [t.definition(t.name), t.separator], color: "#383a42" },
	{
		tag: [
			t.typeName,
			t.className,
			t.number,
			t.changed,
			t.annotation,
			t.modifier,
			t.self,
			t.namespace,
		],
		color: "#c18401",
	},
	{
		tag: [
			t.operator,
			t.operatorKeyword,
			t.url,
			t.escape,
			t.regexp,
			t.link,
			t.special(t.string),
		],
		color: "#0184bc",
	},
	{ tag: [t.meta, t.comment], color: "#a0a1a7" },
	{ tag: t.strong, fontWeight: "bold" },
	{ tag: t.emphasis, fontStyle: "italic" },
	{ tag: t.strikethrough, textDecoration: "line-through" },
	{ tag: t.link, color: "#a0a1a7", textDecoration: "underline" },
	{ tag: t.heading, fontWeight: "bold", color: "#e45649" },
	{
		tag: [t.atom, t.bool, t.special(t.variableName)],
		color: "#986801",
	},
	{ tag: [t.processingInstruction, t.string, t.inserted], color: "#50a14f" },
	{ tag: t.invalid, color: "#000000" },
]);
