import "@fontsource-variable/jetbrains-mono";
import { syntaxHighlighting } from "@codemirror/language";
import {
	Compartment,
	EditorState,
	Prec,
	type Extension,
} from "@codemirror/state";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import {
	commands,
	helix,
	helixModeInfo,
	helixSelectionLayers,
	type HelixBinding,
	type HelixModeColors,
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
	tagHighlight,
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
import { luminance, parseColor } from "../colors";
import { DaemonPreviewer, probeDaemon, setDaemonUrl } from "./daemonPreviewer";
import { oneLightHighlightStyle } from "./oneLight";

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
const contentFontCompartment = new Compartment();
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
	return exts;
}

async function setInputMode(mode: InputMode) {
	if (view === null || mode === inputMode) return;
	inputMode = mode;
	if (mode === "raw") {
		previewer = null;
		outputMode = "text";
		view.dispatch({
			effects: [
				richCompartment.reconfigure([]),
				contentFontCompartment.reconfigure(
					currentStyles !== null ? rawContentFont(currentStyles) : [],
				),
			],
		});
		bubble("input mode: raw text");
	} else {
		// probe afresh on every switch: the daemon may have been started
		// (or stopped) since the last time this editor looked
		daemonUp = await probeDaemon();
		outputMode = "rich";
		view.dispatch({
			effects: [
				richCompartment.reconfigure(richExtensions(daemonUp)),
				contentFontCompartment.reconfigure([]),
			],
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
	bubble(
		`output: ${OUTPUT_LABELS[outputMode]} — space=rich m=markdown h=html t=typst esc=keep`,
	);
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
	// the daemon's compiling renderer is most faithful; without one,
	// pandoc's typst reader converts whole documents daemon-free
	try {
		const daemonHtml = await renderHtml();
		if (outputMode === "markdown") {
			const { htmlToMarkdown, typstToMarkdown } = await import(
				"broetchen-typst"
			);
			return daemonHtml !== null
				? await htmlToMarkdown(daemonHtml)
				: await typstToMarkdown(doc);
		}
		let html = daemonHtml;
		if (html === null) {
			const { typstToHtml } = await import("broetchen-typst");
			html = await typstToHtml(doc);
		}
		return outputMode === "html" ? html : htmlToPlainText(html);
	} catch {
		bubble("conversion failed — submitting typst source");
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

/// undo brot's note-page layout so rich mode fills the field exactly
/// like raw mode: no max width/centering, codemirror's default content
/// and line padding
const richLayoutReset = EditorView.theme({
	"&": { maxWidth: "none", margin: "0" },
	".cm-content": { padding: "4px 0" },
	".cm-line": { padding: "0 2px 0 6px" },
});

/// helix cursor/selection colors adapted to the field: the hue stays
/// birne's one-dark blues/golds, selections are alpha-based so they
/// blend with any background (over one-dark they composite to exactly
/// birne's opaque values), and the char under the block cursor inverts
/// against the text color
function adaptiveModeColors(styles: MimicStyles): HelixModeColors {
	const back = parseColor(styles.backgroundColor);
	const dark = back === null ? true : luminance(back) < 0.5;
	const blue = "116, 137, 207";
	const gold = "199, 155, 87";
	if (dark) {
		return {
			cursorFg: "#282C34",
			normal: {
				cursor: "#7489CF",
				cursorPrimary: "#A5BAF5",
				selection: `rgba(${blue}, 0.17)`,
				selectionPrimary: `rgba(${blue}, 0.33)`,
			},
			select: {
				cursor: "#C79B57",
				cursorPrimary: "#EFC283",
				selection: `rgba(${gold}, 0.18)`,
				selectionPrimary: `rgba(${gold}, 0.31)`,
			},
		};
	}
	return {
		cursorFg: "#FFFFFF",
		normal: {
			cursor: "#6C81C9",
			cursorPrimary: "#44599F",
			selection: `rgba(${blue}, 0.22)`,
			selectionPrimary: `rgba(${blue}, 0.40)`,
		},
		select: {
			cursor: "#C79B57",
			cursorPrimary: "#9A7222",
			selection: `rgba(${gold}, 0.25)`,
			selectionPrimary: `rgba(${gold}, 0.45)`,
		},
	};
}

/// brot's theme, retargeted: the page font/size/colors flow in through
/// the vars; JetBrains Mono stays the mono font like in brot itself
function mimicTheme(styles: MimicStyles): Extension {
	return EditorView.theme({
		"&": {
			fontSize: styles.fontSize,
			backgroundColor: styles.backgroundColor,
			color: styles.color,
			"--font-prop": styles.fontFamily,
			"--font-mono": "'JetBrains Mono Variable', ui-monospace, monospace",
			"--font-size": styles.fontSize,
			"--text": styles.color,
			"--back": styles.backgroundColor,
		},
		".cm-content": {
			caretColor: styles.color,
		},
		"&.cm-focused .cm-cursor": {
			borderLeftColor: styles.color,
		},
	});
}

/// raw mode styles the content like the field; rich mode removes this
/// so brot's typst theme owns the content (mono base, prose opts into
/// --font-prop), avoiding same-property ordering fights entirely
function rawContentFont(styles: MimicStyles): Extension {
	return EditorView.theme({
		".cm-content": {
			fontFamily: styles.fontFamily,
			fontSize: styles.fontSize,
			lineHeight: styles.lineHeight === "normal" ? "1.4" : styles.lineHeight,
		},
	});
}

function createEditor(init: Extract<HostMessage, { type: "broetchen-init" }>) {
	if (init.daemonUrl !== undefined) setDaemonUrl(init.daemonUrl);
	document.documentElement.style.colorScheme = init.styles.colorScheme;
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

	const submit_ = { run: () => void submit() };
	// enter/escape submit only in PLAIN normal mode: helix's select mode
	// shares the normal binding record, so a bindings-level override
	// would leak into select and swallow its escape; a mode-guarded
	// keymap falls through everywhere else
	const submitInPlainNormal = Prec.high(
		keymap.of(
			["Escape", "Enter"].map((key) => ({
				key,
				run: (v: EditorView) => {
					const info = helixModeInfo(v.state);
					if (info?.major === "normal" && info.minor === null) {
						void submit();
						return true;
					}
					return false;
				},
			})),
		),
	);
	const submitBindings: { insert: Record<string, HelixBinding>; normal: Record<string, HelixBinding> } = {
		normal: {
			"Mod-Enter": { ...submit_, checkpoint: true },
		},
		insert: {
			"Mod-Enter": { ...submit_, exitMode: true },
			...(init.singleLine ? { Enter: { ...submit_, exitMode: true } } : {}),
		},
	};

	view = new EditorView({
		doc: init.text,
		parent: editorEl,
		extensions: [
			// style-mod gives earliest-mounted modules priority, so these
			// base-mounted themes beat everything the rich compartment
			// mounts later (the typst theme's fonts, sizes, layout, --hx-*)
			submitInPlainNormal,
			mimicTheme(init.styles),
			contentFontCompartment.of(rawContentFont(init.styles)),
			richLayoutReset,
			// exactly brot's highlighting: the scheme palette colors
			// code-like tokens and tagHighlight then neutralizes
			// content-like ones (heading, prose, raw text) back to the
			// text color — base-mounted and in this order, because brot
			// mounts them in the initial config and compartment batches
			// invert override priority
			syntaxHighlighting(
				init.styles.colorScheme === "dark"
					? oneDarkHighlightStyle
					: oneLightHighlightStyle,
			),
			syntaxHighlighting(tagHighlight),
			EditorView.lineWrapping,
			...(singleLine ? [stripNewlines] : []),
			helix({
				// native typing caret in insert mode, like brot itself
				config: { "editor.cursor-shape.insert": "bar" },
				drawSelection: false,
				modeColors: adaptiveModeColors(init.styles),
				bindings: {
					insert: submitBindings.insert,
					normal: submitBindings.normal,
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
	send({ type: "broetchen-view-ready" });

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
	} else if (msg.type === "broetchen-focus") {
		// firefox: focusing the editor inside the frame isn't enough to
		// route keys after a hide/show cycle; claim window focus too
		window.focus();
		view?.focus();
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
		send({ type: "broetchen-view-ready" });
	}
});

send({ type: "broetchen-ready" });
