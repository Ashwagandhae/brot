/// the previewer wire types; a previewer implementation may produce them
/// however it likes (an http daemon, a wasm compiler, a worker, ...)

export type Utf16Index = number;

export type Utf16Range = { start: Utf16Index; end: Utf16Index };

export type SourceChange =
	| { Replace: string }
	| { Edits: Array<[Utf16Range, string]> };

/// rendered html per source range, in document order
export type SpanIndex = Array<[Utf16Range, string]>;

export type Severity = "Error" | "Warning";

export type Diagnostic = {
	range: Utf16Range;
	message: string;
	hints: Array<[string, Utf16Range | null]>;
	severity: Severity;
};

export type UpdateSourceError =
	| { type: "NoMainSource" }
	| { type: "CompileFailure"; diags: Array<Diagnostic> }
	| { type: "Uninitialized" }
	| { type: "WrongVersion" };

export type PreviewerResult =
	| { type: "Ok"; value: SpanIndex }
	| { type: "Err"; err: UpdateSourceError };

export type SelectionHtmlResult =
	| { type: "Ok"; value: string }
	| { type: "Err"; err: UpdateSourceError };

/// one previewer instance per editor view; how it compiles is up to the
/// implementation
export interface TypstPreviewer {
	updateSource(change: SourceChange): Promise<PreviewerResult>;
	selectionHtml(
		range: Utf16Range,
		replace?: string,
	): Promise<SelectionHtmlResult>;
	closeEditorView(): Promise<void>;
}

export type TypstPreviewerFactory = (editorViewId: string) => TypstPreviewer;
