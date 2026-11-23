import type { SourceChange } from "../../../src-tauri/bindings/SourceChange";
import type { PreviewerResult } from "../../../src-tauri/bindings/PreviewerResult";
import { msg } from "$lib/message";

export class PreviewerApi {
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
	async closeEditorView(): Promise<void> {
		return await this.enqueue(() =>
			msg("previewerCloseEditorView", {
				editorViewId: this.editorViewId,
			}),
		);
	}
}
