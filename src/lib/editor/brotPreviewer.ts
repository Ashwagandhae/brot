import type {
	PreviewerResult,
	SelectionHtmlResult,
	SourceChange,
	TypstPreviewer,
} from "broetchen-typst-preview";
import { msg } from "../message";

/// previews through the brot daemon's typst compiler
export class BrotPreviewer implements TypstPreviewer {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(public editorViewId: string) {}

	private enqueue<T>(run: () => Promise<T>): Promise<T> {
		const next = this.queue.then(run);
		this.queue = next.catch(() => {});
		return next;
	}

	async updateSource(change: SourceChange): Promise<PreviewerResult> {
		return await this.enqueue(() =>
			msg("previewerUpdateSource", {
				change,
				editorViewId: this.editorViewId,
			}),
		);
	}
	async selectionHtml(
		range: { start: number; end: number },
		replace?: string,
	): Promise<SelectionHtmlResult> {
		// goes through the same queue as updateSource, so every pending edit
		// lands before the extraction and the range refers to the synced doc
		return await this.enqueue(() =>
			msg("previewerSelectionHtml", {
				editorViewId: this.editorViewId,
				replace: replace ?? null,
				range,
			}),
		);
	}
	async closeEditorView(): Promise<void> {
		return await this.enqueue(() =>
			msg("previewerCloseEditorView", {
				editorViewId: this.editorViewId,
			}),
		);
	}
}
