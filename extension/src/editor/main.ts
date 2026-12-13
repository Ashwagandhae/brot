import {
	Compartment,
	EditorState,
	Prec,
	type Extension,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import {
	commands,
	helix,
	helixSelectionLayers,
	type HelixBinding,
} from "broetchen-helix";
import {
	dynamicHeadingSizes,
	dynamicHeadingTheme,
	htmlToPlainText,
	indentPlugin,
	inlineMarkupPlugin,
	inlineMarkupTheme,
	listPlugin,
	listTheme,
	theme as typstTheme,
	typst,
	wrappingPlugin,
} from "broetchen-typst";
import { typstPreview } from "broetchen-typst-preview";
import {
	PANEL_STRIP_PX,
	type ElementSettings,
	type EditorMessage,
	type HostMessage,
	type InputMode,
	type MimicStyles,
	type OutputMode,
} from "../protocol";
import { DaemonPreviewer, probeDaemon, setDaemonUrl } from "./daemonPreviewer";

const PARENT_ORIGIN = "*"; // the parent page's origin is unknown by design

function send(msg: EditorMessage) {
	window.parent.postMessage(msg, PARENT_ORIGIN);
}

const OUTPUT_LABELS: Record<OutputMode, string> = {
	text: "raw text",
	rich: "rich (html → text)",
	markdown: "markdown",
	html: "html",
	typst: "typst source",
};

let view: EditorView | null = null;
let currentStyles: MimicStyles | null = null;
let inputMode: InputMode = "raw";
let outputMode: OutputMode = "text";
let singleLine = false;
let daemonUp: boolean | null = null;
let previewer: DaemonPreviewer | null = null;
let lastSubmitted: string | null = null;

const richCompartment = new Compartment();
const chooserCompartment = new Compartment();

function bubble(text: string) {
	send({ type: "broetchen-bubble", text });
}

function settings(): ElementSettings {
	return { inputMode, outputMode };
}

/// rich text extensions; previews only when the daemon answered the probe
function richExtensions(withPreview: boolean): Extension {
	const exts: Extension[] = [
		typst(),
		typstTheme,
		inlineMarkupTheme,
		inlineMarkupPlugin,
		listTheme,
		listPlugin,
		indentPlugin,
		dynamicHeadingSizes,
		dynamicHeadingTheme,
		wrappingPlugin,
	];
	if (withPreview) {
		exts.push(
			typstPreview((editorViewId) => {
				previewer = new DaemonPreviewer(editorViewId);
				return previewer;
			}),
		);
	}
	// the typst theme sets its own fonts, colors and a 0.9x font size;
	// a later-registered copy of the mimic theme wins the css order and
	// keeps the field's look
	if (currentStyles !== null) {
		exts.push(mimicTheme(currentStyles));
	}
	return exts;
}

async function setInputMode(mode: InputMode) {
	if (view === null || mode === inputMode) return;
	inputMode = mode;
	if (mode === "raw") {
		previewer = null;
		outputMode = "text";
		view.dispatch({ effects: richCompartment.reconfigure([]) });
		bubble("input mode: raw text");
	} else {
		if (daemonUp === null) daemonUp = await probeDaemon();
		outputMode = "rich";
		view.dispatch({
			effects: richCompartment.reconfigure(richExtensions(daemonUp)),
		});
		bubble(
			daemonUp
				? "input mode: rich typst"
				: "input mode: rich typst (no daemon — previews off)",
		);
	}
}

function setOutputMode(mode: OutputMode) {
	outputMode = mode;
	bubble(`output: ${OUTPUT_LABELS[mode]}`);
}

/// `space o` chooser: capture exactly one key for the output mode
function openOutputChooser() {
	if (view === null) return;
	if (inputMode === "raw") {
		bubble("raw input mode always outputs raw text");
		return;
	}
	bubble("output? space=rich  m=markdown  h=html  t=typst");
	const close = () => {
		view?.dispatch({ effects: chooserCompartment.reconfigure([]) });
	};
	const pick = (mode: OutputMode) => () => {
		close();
		setOutputMode(mode);
		return true;
	};
	view.dispatch({
		effects: chooserCompartment.reconfigure(
			Prec.highest(
				keymap.of([
					{ key: " ", run: pick("rich") },
					{ key: "m", run: pick("markdown") },
					{ key: "h", run: pick("html") },
					{ key: "t", run: pick("typst") },
					{
						key: "Escape",
						run: () => {
							close();
							bubble("output unchanged");
							return true;
						},
					},
				]),
			),
		),
	});
}

/// render the whole document to html through the daemon; the doc travels
/// as `replace` since the lazy preview plugin may not have synced yet
async function renderHtml(): Promise<string | null> {
	if (view === null || previewer === null) return null;
	try {
		const doc = view.state.doc.toString();
		const result = await previewer.selectionHtml(
			{ start: 0, end: doc.length },
			doc,
		);
		return result.type === "Ok" ? result.value : null;
	} catch {
		return null;
	}
}

async function outputText(): Promise<string> {
	if (view === null) return "";
	const doc = view.state.doc.toString();
	if (inputMode === "raw" || outputMode === "typst" || outputMode === "text") {
		return doc;
	}
	const html = await renderHtml();
	if (html === null) {
		bubble("no daemon — submitting typst source instead");
		return doc;
	}
	switch (outputMode) {
		case "html":
			return html;
		case "rich":
			return htmlToPlainText(html);
		case "markdown": {
			try {
				const { htmlToMarkdown } = await import("broetchen-typst");
				return await htmlToMarkdown(html);
			} catch {
				bubble("markdown conversion failed — submitting typst source");
				return doc;
			}
		}
		default:
			return doc;
	}
}

let submitting = false;

async function submit() {
	if (view === null || submitting) return;
	submitting = true;
	try {
		const text = await outputText();
		lastSubmitted = view.state.doc.toString();
		send({ type: "broetchen-submit", text, settings: settings() });
	} finally {
		submitting = false;
	}
}

function closeWithoutSubmit() {
	send({ type: "broetchen-close" });
}

/// single-line fields must never receive a newline
const stripNewlines = EditorState.transactionFilter.of((tr) => {
	if (!tr.docChanged) return tr;
	let hasNewline = false;
	tr.changes.iterChanges((_f, _t, _f2, _t2, inserted) => {
		if (inserted.toString().includes("\n")) hasNewline = true;
	});
	if (!hasNewline) return tr;
	return [];
});

function mimicTheme(styles: MimicStyles): Extension {
	return EditorView.theme({
		"&": {
			fontSize: styles.fontSize,
			backgroundColor: styles.backgroundColor,
			color: styles.color,
			"--font-prop": styles.fontFamily,
			"--font-mono": styles.fontFamily,
			"--font-size": styles.fontSize,
			"--font-size-mono": styles.fontSize,
			"--text": styles.color,
			"--back": styles.backgroundColor,
		},
		".cm-content": {
			fontFamily: styles.fontFamily,
			fontSize: styles.fontSize,
			lineHeight: styles.lineHeight === "normal" ? "1.4" : styles.lineHeight,
			caretColor: styles.color,
		},
		"&.cm-focused .cm-cursor": {
			borderLeftColor: styles.color,
		},
	});
}

function createEditor(init: Extract<HostMessage, { type: "broetchen-init" }>) {
	if (init.daemonUrl !== undefined) setDaemonUrl(init.daemonUrl);
	currentStyles = init.styles;
	inputMode = init.settings.inputMode;
	outputMode = init.settings.outputMode;
	singleLine = init.singleLine;

	const editorEl = document.getElementById("editor");
	if (editorEl === null) return;
	// pin the editor to the textarea-shaped region; the strip is left free
	// for the command panel on the configured edge
	editorEl.style.top = init.panelEdge === "top" ? `${PANEL_STRIP_PX}px` : "0";
	editorEl.style.bottom =
		init.panelEdge === "bottom" ? `${PANEL_STRIP_PX}px` : "0";
	const panelStyle = document.createElement("style");
	panelStyle.textContent = `.cm-panels { ${init.panelEdge}: 0 !important; top: auto; }`;
	if (init.panelEdge === "top") {
		panelStyle.textContent = `.cm-panels { top: 0 !important; bottom: auto; }`;
	}
	document.head.appendChild(panelStyle);

	const submitBinding: Record<string, HelixBinding> = {
		"Mod-Enter": { run: () => void submit(), checkpoint: true },
	};

	view = new EditorView({
		doc: init.text,
		parent: editorEl,
		extensions: [
			mimicTheme(init.styles),
			EditorView.lineWrapping,
			...(singleLine ? [stripNewlines] : []),
			helix({
				// native typing caret in insert mode, like brot itself
				config: { "editor.cursor-shape.insert": "bar" },
				drawSelection: false,
				bindings: {
					insert: {
						"Mod-Enter": { run: () => void submit(), exitMode: true },
					},
					normal: submitBinding,
					space: {
						i: () => void setInputMode(inputMode === "raw" ? "rich" : "raw"),
						o: () => openOutputChooser(),
					},
				},
			}),
			commands.of([
				{
					name: "w",
					aliases: ["write"],
					help: "submit to the page",
					handler: () => void submit(),
				},
				{
					name: "q",
					aliases: ["quit"],
					help: "close without submitting",
					handler: () => closeWithoutSubmit(),
				},
				{
					name: "wq",
					help: "submit and close",
					handler: () => void submit(),
				},
			]),
			helixSelectionLayers,
			richCompartment.of([]),
			chooserCompartment.of([]),
		],
	});
	view.focus();

	if (inputMode === "rich") {
		// re-enter rich mode from saved settings (probes the daemon)
		inputMode = "raw";
		const restore = outputMode;
		void setInputMode("rich").then(() => {
			outputMode = restore;
		});
	}
}

window.addEventListener("message", (event: MessageEvent) => {
	const msg = event.data as HostMessage;
	if (msg.type === "broetchen-init") {
		createEditor(msg);
	} else if (msg.type === "broetchen-sync") {
		if (view === null) return;
		const current = view.state.doc.toString();
		// seed the buffer with the page's text; the un-checkpointed replace
		// means an immediate undo steps back through past submissions
		if (msg.text !== current && msg.text !== lastSubmitted) {
			view.dispatch({
				changes: { from: 0, to: current.length, insert: msg.text },
			});
		}
		view.focus();
	}
});

send({ type: "broetchen-ready" });
