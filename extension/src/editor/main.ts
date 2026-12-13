import "@fontsource-variable/jetbrains-mono";
import { closeBrackets } from "@codemirror/autocomplete";
import { insertNewline } from "@codemirror/commands";
import { bracketMatching, syntaxHighlighting } from "@codemirror/language";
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
	helixAddCheckpoint,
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
	insertNewlineContinueTypstList,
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
	type CustomShortcut,
	type FieldSelection,
	type InputMode,
	type MimicStyles,
	type OutputMode,
} from "../protocol";
import { luminance, parseColor } from "../colors";
import { DaemonPreviewer, probeDaemon, setDaemonUrl } from "./daemonPreviewer";
import { codeMonoFonts, oneLightHighlightStyle } from "./oneLight";

/// all traffic rides the private port the host transfers in; until it
/// arrives, outgoing messages queue
let hostPort: MessagePort | null = null;
const outbox: EditorMessage[] = [];

function send(msg: EditorMessage) {
	if (hostPort !== null) hostPort.postMessage(msg);
	else outbox.push(msg);
}

const OUTPUT_LABELS: Record<OutputMode, string> = {
	text: "raw text",
	rich: "rich",
	plain: "plain",
	markdown: "md",
	html: "html",
	typst: "typ",
};

let view: EditorView | null = null;
let currentStyles: MimicStyles | null = null;
let inputMode: InputMode = "raw";
let outputMode: OutputMode = "text";
let singleLine = false;
let daemonUp: boolean | null = null;
let previewer: DaemonPreviewer | null = null;
let lastSubmitted: string | null = null;
/// the converted text actually written to the field; while the field
/// still matches it, the buffer keeps the typst source on reopen
let lastWritten: string | null = null;
let submittedState: EditorState | null = null;

const richCompartment = new Compartment();
const chooserCompartment = new Compartment();

function bubble(text: string, sticky = false) {
	send({ type: "broetchen-bubble", text, sticky });
}

/// a resolved sticky prompt hides at once
function hideBubble() {
	send({ type: "broetchen-bubble-hide" });
}

function settings(): ElementSettings {
	return { inputMode, outputMode };
}

function announceSettings() {
	send({ type: "broetchen-settings", settings: settings() });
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
		view.dispatch({ effects: richCompartment.reconfigure([]) });
		bubble("in: raw");
		announceSettings();
	} else {
		// probe afresh on every switch: the daemon may have been started
		// (or stopped) since the last time this editor looked
		daemonUp = await probeDaemon();
		outputMode = "rich";
		view.dispatch({
			effects: richCompartment.reconfigure(richExtensions(daemonUp)),
		});
		bubble(daemonUp ? "in: typst" : "in: typst (no daemon)");
		announceSettings();
	}
}

function setOutputMode(mode: OutputMode) {
	outputMode = mode;
	bubble(`out: ${OUTPUT_LABELS[mode]}`);
	announceSettings();
}

/// `space o` chooser: capture exactly one key for the output mode
function openOutputChooser() {
	if (view === null) return;
	if (inputMode === "raw") {
		bubble("raw");
		return;
	}
	bubble(
		`out: ${OUTPUT_LABELS[outputMode]} [space] rich [p] plain [m] md [h] html [t] typ`,
		true,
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
					{ key: "p", run: pick("plain") },
					{ key: "m", run: pick("markdown") },
					{ key: "h", run: pick("html") },
					{ key: "t", run: pick("typst") },
					{
						key: "Escape",
						run: () => {
							close();
							bubble("out: kept");
							return true;
						},
					},
					{
						any: (_v, event) => {
							if (["Shift", "Meta", "Alt", "Control"].includes(event.key)) {
								return false;
							}
							if (![" ", "p", "m", "h", "t", "Escape"].includes(event.key)) {
								close();
								bubble("out: kept");
							}
							return false;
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

async function outputText(): Promise<{ text: string; html?: string }> {
	if (view === null) return { text: "" };
	const doc = view.state.doc.toString();
	if (inputMode === "raw" || outputMode === "typst" || outputMode === "text") {
		return { text: doc };
	}
	// the daemon's compiling renderer is most faithful; without one,
	// pandoc's typst reader converts whole documents daemon-free
	try {
		const daemonHtml = await renderHtml();
		if (outputMode === "markdown") {
			const { htmlToMarkdown, typstToMarkdown } = await import(
				"broetchen-typst"
			);
			const md =
				daemonHtml !== null
					? await htmlToMarkdown(daemonHtml)
					: await typstToMarkdown(doc);
			return { text: md.replace(/\n+$/, "") };
		}
		let html = daemonHtml;
		if (html === null) {
			const { typstToHtml } = await import("broetchen-typst");
			html = await typstToHtml(doc);
		}
		if (outputMode === "html") return { text: html };
		// plain: the html's textContent, the way brot derives it — never
		// the html flavor, even in contenteditables
		if (outputMode === "plain") return { text: htmlToPlainText(html) };
		// rich: plain text for plain fields, the html flavor for
		// contenteditables (pasted-in formatting, e.g. gmail)
		return { text: htmlToPlainText(html), html };
	} catch {
		bubble("convert failed — sent typ");
		return { text: doc };
	}
}

let submitting = false;

async function submit(close = true) {
	if (view === null || submitting) return;
	submitting = true;
	// snapshot now; the first change after this submission pushes it as
	// an undo checkpoint, so u walks back through submissions
	submittedState = view.state;
	try {
		const out = await outputText();
		lastSubmitted = view.state.doc.toString();
		lastWritten = out.text;
		send({
			type: "broetchen-submit",
			text: out.text,
			html: out.html,
			settings: settings(),
			close,
		});
	} finally {
		submitting = false;
	}
}

/// best effort: mirror the field's caret/selection; helix's widening
/// turns a plain cursor into its block form, end-of-text included
function applyFieldSelection(sel: FieldSelection | undefined) {
	if (view === null || sel === undefined) return;
	const len = view.state.doc.length;
	const anchor = Math.max(0, Math.min(sel.anchor, len));
	const head = Math.max(0, Math.min(sel.head, len));
	try {
		view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
	} catch {
		// malformed offsets: keep the default selection
	}
}

/// which edge of the window the command strip occupies; the host
/// re-sends this as the overlay moves (e.g. split view above the field
/// wants the strip on top so the editor hugs the field)
let panelStyle: HTMLStyleElement | null = null;

function applyPanelEdge(edge: "top" | "bottom") {
	const editorEl = document.getElementById("editor");
	if (editorEl === null) return;
	editorEl.style.top = edge === "top" ? `${PANEL_STRIP_PX}px` : "0";
	editorEl.style.bottom = edge === "bottom" ? `${PANEL_STRIP_PX}px` : "0";
	if (panelStyle === null) {
		panelStyle = document.createElement("style");
		document.head.appendChild(panelStyle);
	}
	panelStyle.textContent =
		edge === "top"
			? `.cm-panels { top: 0 !important; bottom: auto; }`
			: `.cm-panels { bottom: 0 !important; top: auto; }`;
}

/// report when the command line opens/closes, so the host can anchor
/// bubbles to the visible editor edge instead of the invisible strip
let panelObserver: MutationObserver | null = null;

function watchPanelState() {
	if (panelObserver !== null) return;
	const panel = document.querySelector(".cm-hx-command-panel");
	if (panel === null) return;
	let last: boolean | null = null;
	const report = () => {
		const open = panel.classList.contains("cm-panel-open");
		if (open !== last) {
			last = open;
			send({ type: "broetchen-panel-state", open });
		}
	};
	panelObserver = new MutationObserver(report);
	panelObserver.observe(panel, { attributes: true, attributeFilter: ["class"] });
	report();
}

/// the page-level open shortcut can't reach the content script while
/// the iframe has focus, so the same combo submits from inside here
let shortcutInstalled = false;

function installShortcutSubmit(shortcut: CustomShortcut | undefined) {
	if (shortcut === undefined || shortcutInstalled) return;
	shortcutInstalled = true;
	window.addEventListener(
		"keydown",
		(event) => {
			if (
				event.code === shortcut.code &&
				event.metaKey === shortcut.meta &&
				event.ctrlKey === shortcut.ctrl &&
				event.altKey === shortcut.alt &&
				event.shiftKey === shortcut.shift
			) {
				event.preventDefault();
				event.stopPropagation();
				void submit();
			}
		},
		true,
	);
}

/// mirror the doc into plain fields while typing, so sites that react
/// to input live (search dropdowns) keep working mid-edit
let liveTimer: number | undefined;

function scheduleLive(text: string) {
	clearTimeout(liveTimer);
	liveTimer = window.setTimeout(() => {
		send({ type: "broetchen-live", text });
	}, 120);
}

function closeWithoutSubmit() {
	send({ type: "broetchen-close" });
}

/// space w f: grow the window to at least 30 mono lines by 50 chars
function requestFixed(v: EditorView) {
	const styles = getComputedStyle(v.scrollDOM);
	const padX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
	send({
		type: "broetchen-layout",
		layout: {
			mode: "fixed",
			minWidth: Math.ceil(50 * v.defaultCharacterWidth + padX + 16),
			minHeight: Math.ceil(30 * v.defaultLineHeight + 8),
		},
	});
}

/// space w v: split view beside the field so both stay visible
function requestSplit(v: EditorView) {
	send({
		type: "broetchen-layout",
		layout: { mode: "split", multiline: v.state.doc.lines > 1 },
	});
}

/// space w chooser: capture exactly one key for the window layout
function openWindowChooser(v: EditorView) {
	bubble("win: [w] grow [v] split", true);
	const close = () => {
		v.dispatch({ effects: chooserCompartment.reconfigure([]) });
	};
	v.dispatch({
		effects: chooserCompartment.reconfigure(
			Prec.highest(
				keymap.of([
					{
						key: "w",
						run: () => {
							close();
							hideBubble();
							requestFixed(v);
							return true;
						},
					},
					{
						key: "v",
						run: () => {
							close();
							hideBubble();
							requestSplit(v);
							return true;
						},
					},
					{
						key: "Escape",
						run: () => {
							close();
							bubble("win: kept");
							return true;
						},
					},
					{
						any: (_v, event) => {
							if (["Shift", "Meta", "Alt", "Control"].includes(event.key)) {
								return false;
							}
							if (!["w", "v", "Escape"].includes(event.key)) {
								close();
								bubble("win: kept");
							}
							return false;
						},
					},
				]),
			),
		),
	});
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
	// heading glyphs inherit size and color from the cm-heading-N
	// wrapper: the highlighter spans inside would otherwise clamp the
	// size back to --font-size and tint the text with whichever
	// highlight style happens to win the stylesheet order that build
	".cm-heading-text span": {
		fontSize: "inherit !important",
		color: "inherit !important",
	},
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
			fontWeight: styles.fontWeight ?? "normal",
			fontStyle: styles.fontStyle ?? "normal",
			backgroundColor: styles.backgroundColor,
			color: styles.color,
			"--font-prop": styles.fontFamily,
			"--font-mono": "'JetBrains Mono Variable', ui-monospace, monospace",
			"--font-size": styles.fontSize,
			// mono at full field size (not brot's 0.9x): the block anchor
			// sizes off the base font on empty lines and line ends, and
			// must not change when toggling input modes
			"--font-size-mono": styles.fontSize,
			"--text": styles.color,
			"--back": styles.backgroundColor,
		},
		".cm-content": {
			// the field font is the strut in BOTH modes: a mono strut
			// under prop spans unions baselines into a taller line box,
			// which showed as a 3px drift on google translate
			fontFamily: styles.fontFamily,
			fontSize: styles.fontSize,
			caretColor: styles.color,
			// unitless ratio keeps line boxes identical across raw/rich
			// (no layout shift on space i) while headings still scale
			...(lineHeightRatio(styles) !== null
				? { lineHeight: String(lineHeightRatio(styles)) }
				: {}),
		},
		"&.cm-focused .cm-cursor": {
			borderLeftColor: styles.color,
		},
	});
}

/// raw mode styles the content like the field; rich mode removes this
/// so brot's typst theme owns the content (mono base, prose opts into
/// --font-prop), avoiding same-property ordering fights entirely
function lineHeightRatio(styles: MimicStyles): number | null {
	const lh = parseFloat(styles.lineHeight);
	const fs = parseFloat(styles.fontSize);
	if (!Number.isFinite(lh) || !Number.isFinite(fs) || fs <= 0) return null;
	return lh / fs;
}

function rawContentFont(styles: MimicStyles): Extension {
	return EditorView.theme({
		".cm-content": {
			fontFamily: styles.fontFamily,
			fontSize: styles.fontSize,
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
	applyPanelEdge(init.panelEdge);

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
	// a real command for insert-mode enter: without a keymap binding the
	// newline rides the browser's native editing path, which firefox
	// drops on an empty last line; also brings brot's list continuation
	const insertEnter = keymap.of([
		{
			key: "Enter",
			run: (v: EditorView) => {
				if (helixModeInfo(v.state)?.major !== "insert") return false;
				return insertNewlineContinueTypstList(v);
			},
		},
		{
			// a newline that never submits, even in single-line fields'
			// submit-on-enter insert mode
			key: "Shift-Enter",
			run: (v: EditorView) => {
				if (helixModeInfo(v.state)?.major !== "insert") return false;
				return insertNewline(v);
			},
		},
	]);
	const submitKeep = { run: () => void submit(false) };
	const submitBindings: {
		insert: Record<string, HelixBinding>;
		normal: Record<string, HelixBinding>;
	} = {
		normal: {
			"Mod-Enter": { ...submitKeep, checkpoint: true },
		},
		insert: {
			"Mod-Enter": { ...submitKeep, exitMode: false },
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
			// like brot: auto-close brackets/quotes in both input modes
			bracketMatching(),
			closeBrackets(),
			mimicTheme(init.styles),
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
			// code-like tokens opt INTO mono now that the base strut is
			// the field font
			syntaxHighlighting(codeMonoFonts),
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
						w: (v) => openWindowChooser(v as EditorView),
					},
				},
			}),
			commands.of([
				{
					name: "w",
					aliases: ["write"],
					help: "submit to the page without closing",
					handler: () => void submit(false),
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
			insertEnter,
			EditorView.updateListener.of((update) => {
				if (update.docChanged) {
					// the first change after a submission marks its boundary
					if (submittedState !== null && view !== null) {
						const snap = submittedState;
						submittedState = null;
						queueMicrotask(() => {
							if (view !== null) helixAddCheckpoint(view, snap);
						});
					}
					scheduleLive(update.state.doc.toString());
				}
			}),
		],
	});
	applyFieldSelection(init.selection);
	installShortcutSubmit(init.shortcut);
	view.focus();
	send({ type: "broetchen-view-ready" });
	watchPanelState();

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
	const data = event.data as { type?: string } | null;
	if (data?.type === "broetchen-port" && event.ports[0] !== undefined) {
		if (hostPort !== null) return; // already adopted an earlier port
		hostPort = event.ports[0];
		hostPort.onmessage = (ev) => handleHostMessage(ev.data as HostMessage);
		send({ type: "broetchen-ready" });
		while (outbox.length > 0) {
			hostPort.postMessage(outbox.shift());
		}
	}
});

function handleHostMessage(msg: HostMessage) {
	if (msg.type === "broetchen-init") {
		createEditor(msg);
	} else if (msg.type === "broetchen-submit-request") {
		void submit();
	} else if (msg.type === "broetchen-panel-edge") {
		applyPanelEdge(msg.edge);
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
		if (
			msg.text !== current &&
			msg.text !== lastSubmitted &&
			msg.text !== lastWritten
		) {
			view.dispatch({
				changes: { from: 0, to: current.length, insert: msg.text },
			});
		}
		applyFieldSelection(msg.selection);
		view.focus();
		send({ type: "broetchen-view-ready" });
	}
}
