import type { Extension } from "@codemirror/state";
import { selectionHtmlRenderer } from "broetchen-typst";
import {
	previewStateField,
	selectionToHtml,
	typstPreviewerFactory,
	updateSourcePlugin,
} from "./previewExtension";
import { diagnosticCursorTooltip, previewLinter } from "./previewLinter";
import {
	previewDecorationPlugin,
	previewTheme,
	previewTooltipField,
} from "./previewRender";
import type { TypstPreviewerFactory } from "./types";

export * from "./types";
export {
	previewStateField,
	updateSourcePlugin,
	UpdateSourcePlugin,
	selectionToHtml,
	typstPreviewerFactory,
	getHtmlFromCache,
	previewerResultEffect,
	type PreviewState,
} from "./previewExtension";
export { previewLinter, diagnosticCursorTooltip } from "./previewLinter";
export {
	previewTheme,
	previewTooltipField,
	previewDecorationPlugin,
} from "./previewRender";
export { getPreviewAreas, PreviewArea } from "./previewArea";

/// the whole preview stack, compiled by previewers the factory creates;
/// also fulfills broetchen-typst's copy-as-html renderer
export function typstPreview(factory: TypstPreviewerFactory): Extension {
	return [
		typstPreviewerFactory.of(factory),
		previewStateField,
		updateSourcePlugin,
		previewTheme,
		previewDecorationPlugin,
		previewTooltipField,
		previewLinter,
		diagnosticCursorTooltip,
		selectionHtmlRenderer.of(async (view) => {
			const res = await selectionToHtml(view);
			return res?.type === "Ok" ? res.value : null;
		}),
	];
}
