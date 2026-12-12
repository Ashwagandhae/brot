import { Facet, StateField, StateEffect, type ChangeSet } from "@codemirror/state";
import {
	type EditorView,
	ViewPlugin,
	type ViewUpdate,
	type PluginValue,
} from "@codemirror/view";
import type {
	Diagnostic,
	PreviewerResult,
	SelectionHtmlResult,
	SourceChange,
	TypstPreviewer,
	TypstPreviewerFactory,
} from "./types";
import { getPreviewAreas } from "./previewArea";

/// where previews come from; without a factory the preview extension is
/// inert
export const typstPreviewerFactory = Facet.define<
	TypstPreviewerFactory,
	TypstPreviewerFactory | null
>({
	combine: (values) => values[0] ?? null,
});

export type PreviewerResultEffect = {
	version: number;
	result: PreviewerResult;
};

export const previewerResultEffect =
	StateEffect.define<PreviewerResultEffect>();

export type PreviewMap = Partial<Record<`${number}-${number}`, string>>;
export type PreviousPreviewMap = {
	map: PreviewMap;
	changes: ChangeSet;
};
export type PreviewStatusMap =
	| { type: "normal"; map: PreviewMap }
	| {
			type: "compileErr";
			prevMap: PreviousPreviewMap | null;
			diags: Diagnostic[] | null;
	  }
	| { type: "loading"; prevMap: PreviousPreviewMap | null };
export type PreviewState = {
	docVersion: number;
	statusMap: PreviewStatusMap;
};
export function getRangeKey(range: {
	start: number;
	end: number;
}): `${number}-${number}` {
	return `${range.start}-${range.end}`;
}
export function getMap(statusMap: PreviewStatusMap): PreviewMap | null {
	if (statusMap.type === "normal") {
		return statusMap.map;
	} else {
		return statusMap.prevMap?.map ?? null;
	}
}
function getPrevMap(
	statusMap: PreviewStatusMap,
	changes: ChangeSet,
): PreviousPreviewMap | null {
	if (statusMap.type === "normal") {
		return {
			map: statusMap.map,
			changes,
		};
	}
	if (statusMap.prevMap === null) {
		return null;
	}
	return {
		map: statusMap.prevMap.map,
		changes: statusMap.prevMap.changes.compose(changes),
	};
}
export const previewStateField = StateField.define<PreviewState>({
	create: () => ({
		docVersion: 0,
		statusMap: { type: "loading", prevMap: null },
	}),
	update: (value, transaction) => {
		if (transaction.docChanged) {
			return {
				docVersion: value.docVersion + 1,
				statusMap: {
					prevMap: getPrevMap(value.statusMap, transaction.changes),
					type: "loading",
				},
			};
		}
		let newStatusMap = value.statusMap;
		let changed = false;
		for (const effect of transaction.effects) {
			if (effect.is(previewerResultEffect)) {
				const res = effect.value;
				if (value.statusMap !== null && value.statusMap.type !== "loading")
					continue;
				if (res.version !== value.docVersion) continue;
				if (res.result.type === "Ok") {
					const map: PreviewMap = {};
					for (const [range, html] of res.result.value) {
						const key = getRangeKey(range);
						map[key] = html;
					}
					changed = true;
					newStatusMap = { type: "normal", map };
				} else {
					let diags = null;
					if (res.result.err.type == "CompileFailure") {
						diags = res.result.err.diags;
					}
					changed = true;
					newStatusMap = {
						type: "compileErr",
						diags,
						prevMap: value.statusMap.prevMap,
					};
				}
			}
		}
		if (changed) {
			return { docVersion: value.docVersion, statusMap: newStatusMap };
		} else {
			return value;
		}
	},
});
export class UpdateSourcePlugin {
	init: boolean;
	api: TypstPreviewer | null;
	constructor(view: EditorView) {
		this.init = false;
		const factory = view.state.facet(typstPreviewerFactory);
		this.api = factory?.(crypto.randomUUID()) ?? null;
		this.maybeInit(view);
	}
	maybeInit(view: EditorView) {
		if (this.init || this.api == null) {
			return;
		}
		const previewAreas = getPreviewAreas(view.visibleRanges, view.state);
		if (previewAreas.size > 0) {
			const initialText = view.state.doc.toString();
			updateSource(view, { Replace: initialText }, this.api);
			this.init = true;
		}
	}

	update(update: ViewUpdate) {
		if (!this.init) {
			this.maybeInit(update.view);
			return;
		}
		if (this.init && this.api != null && update.docChanged) {
			const edits: [{ start: number; end: number }, string][] = [];

			update.changes.iterChanges((start, end, _fromB, _toB, inserted) => {
				edits.unshift([{ start, end }, inserted.toString()]);
			});
			updateSource(update.view, { Edits: edits }, this.api);
		}
	}
	destroy(): void {
		this.api?.closeEditorView();
	}
}
export const updateSourcePlugin = ViewPlugin.fromClass(UpdateSourcePlugin);
export function updateSource(
	view: EditorView,
	change: SourceChange,
	api: TypstPreviewer,
) {
	(async () => {
		const previewState = view.state.field(previewStateField);
		const version = previewState.docVersion;

		const result = await api.updateSource(change);
		view.dispatch({ effects: previewerResultEffect.of({ version, result }) });
	})();
}

/**
 * Renders the main selection as HTML via the previewer.
 *
 * The previewer is created lazily (only once preview areas are visible), so
 * when the edit stream isn't running yet the full document travels with the
 * request. `init` is deliberately not flipped: a one-off extraction should
 * not start compile-per-keystroke for a document with no visible previews.
 * A stale backend world is harmless, because real init always sends a full
 * Replace.
 */
export async function selectionToHtml(
	view: EditorView,
): Promise<SelectionHtmlResult | null> {
	const plugin = view.plugin(updateSourcePlugin);
	if (plugin == null || plugin.api == null) return null;
	const sel = view.state.selection.main;
	const replace = plugin.init ? undefined : view.state.doc.toString();
	return await plugin.api.selectionHtml({ start: sel.from, end: sel.to }, replace);
}

export function getHtmlFromCache(
	previewState: PreviewState,
	start: number,
	end: number,
): string | undefined {
	const statusMap = previewState.statusMap;
	if (statusMap === null) {
		return undefined;
	}
	return getMap(statusMap)?.[getRangeKey({ start, end })];
}
