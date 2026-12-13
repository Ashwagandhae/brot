import {
	compositeOver,
	ensureContrast,
	luminance,
	parseColor,
	type Rgba,
} from "./colors";
import {
	PANEL_STRIP_PX,
	type CustomShortcut,
	type EditorMessage,
	type ElementSettings,
	type FieldSelection,
	type HostMessage,
	type MimicStyles,
} from "./protocol";

type Editable = HTMLTextAreaElement | HTMLInputElement | HTMLElement;

const EDITOR_URL = browser.runtime.getURL("editor.html");
const Z_INDEX = "2147483646";

const DEFAULT_SETTINGS: ElementSettings = {
	inputMode: "raw",
	outputMode: "text",
};

/// text-like input types; password stays out on purpose (the editor
/// must never display or mirror one), and so do non-text controls
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", ""]);

function isEditable(el: Element | null): el is Editable {
	if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
	if (el instanceof HTMLInputElement) {
		return TEXT_INPUT_TYPES.has(el.type) && !el.readOnly && !el.disabled;
	}
	return el instanceof HTMLElement && el.isContentEditable;
}

/// slate/lexical editors (discord, google messages) focus inner nodes
/// and scatter zero-width padding; normalize to the visible textbox root
function normalizeTarget(el: Editable): Editable {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		return el;
	}
	const root = el.closest<HTMLElement>('[role="textbox"]');
	if (root !== null && root.isContentEditable) return root;
	return el;
}

/// best-effort carry-over of the field's caret/selection, as offsets
/// into the text the editor is seeded with
function fieldSelection(el: Editable): FieldSelection | null {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		const start = el.selectionStart ?? 0;
		const end = el.selectionEnd ?? start;
		return el.selectionDirection === "backward"
			? { anchor: end, head: start }
			: { anchor: start, head: end };
	}
	const sel = window.getSelection();
	if (sel === null || sel.rangeCount === 0 || sel.anchorNode === null) {
		return null;
	}
	if (!el.contains(sel.anchorNode)) return null;
	const offset = (node: Node, off: number) => {
		const range = document.createRange();
		range.setStart(el, 0);
		range.setEnd(node, off);
		return range.toString().replace(/[\u200B-\u200D\uFEFF]/g, "").length;
	};
	try {
		return {
			anchor: offset(sel.anchorNode, sel.anchorOffset),
			head: offset(sel.focusNode ?? sel.anchorNode, sel.focusOffset),
		};
	} catch {
		return null;
	}
}

/// the element whose computed styles actually describe the visible
/// text: the parent of the first real text node, else the field itself
function styleSource(el: Editable): Element {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		return el;
	}
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if ((node.textContent ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim() !== "") {
			return node.parentElement ?? el;
		}
	}
	return el;
}

/// the field's current plain text, whatever kind of field it is
function fieldText(el: Editable): string {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		return el.value;
	}
	// innerText renders \n for line/paragraph breaks; a lone trailing
	// newline is just the last block's terminator. slate-style editors
	// pad lines with zero-width characters that would become invisible
	// anchor-eating chars in the editor
	return el.innerText
		.replace(/[\u200B-\u200D\uFEFF]/g, "")
		.replace(/\n$/, "");
}

/// zapper-style fingerprint for "the same part of the UI": built only
/// from signals that survive reloads and re-renders. Framework ids
/// (react's :r5:) and hashed class suffixes (discord's textArea_bdf0de)
/// are normalized away; the path of stable tokens up the tree
/// identifies "the discord message box" rather than one dom node
function stableToken(el: Element): string {
	const parts: string[] = [el.tagName.toLowerCase()];
	// durable semantics only: classes churn with framework state
	// (github flips wrapper classes between focus states, breaking
	// save/load key equality), so they stay out entirely
	for (const attr of ["role", "name", "type", "data-testid", "data-slate-editor", "contenteditable"]) {
		const v = el.getAttribute(attr);
		if (v !== null) parts.push(`${attr}=${v}`);
	}
	const placeholder = el.getAttribute("placeholder");
	if (placeholder !== null) {
		parts.push(`ph=${placeholder.toLowerCase().replace(/[\d#@].*$/, "").trim()}`);
	}
	const id = el.id;
	if (id && !/\d|^:|^radix/.test(id)) parts.push(`#${id}`);
	return parts.join("|");
}

function settingsKey(el: Editable): string | null {
	const tokens: string[] = [];
	let node: Element | null = el;
	for (let depth = 0; node !== null && depth < 6; depth++) {
		tokens.unshift(stableToken(node));
		node = node.parentElement;
	}
	if (tokens.length === 0) return null;
	return `broetchen:${location.origin}:${tokens.join(">")}`;
}

async function loadSettings(el: Editable): Promise<ElementSettings> {
	const key = settingsKey(el);
	if (key === null) return { ...DEFAULT_SETTINGS };
	try {
		const stored = await browser.storage.local.get(key);
		const value = stored[key] as Partial<ElementSettings> | undefined;
		return { ...DEFAULT_SETTINGS, ...value };
	} catch {
		return { ...DEFAULT_SETTINGS };
	}
}

async function saveSettings(el: Editable, settings: ElementSettings) {
	const key = settingsKey(el);
	if (key === null) return;
	try {
		await browser.storage.local.set({ [key]: settings });
	} catch {
		// storage may be unavailable (private browsing restrictions); non-fatal
	}
}

/// fields are often transparent or sit on translucent layers (discord
/// tints panels over the app background); composite every painted
/// layer up the chain until one is opaque, so the editor matches the
/// pixels the user actually sees
function resolveBackground(el: Element): string {
	const layers: Rgba[] = [];
	let opaque = false;
	for (
		let node: Element | null = el;
		node !== null;
		node = node.parentElement
	) {
		const parsed = parseColor(getComputedStyle(node).backgroundColor);
		if (parsed === null || parsed.a === 0) continue;
		layers.push(parsed);
		if (parsed.a >= 0.97) {
			opaque = true;
			break;
		}
	}
	// nothing opaque anywhere (portal/popout layers): assume dark —
	// safer with light text, and real light sites paint backgrounds
	let result: Rgba = opaque
		? (layers.pop() as Rgba)
		: { r: 40, g: 44, b: 52, a: 1 };
	while (layers.length > 0) {
		result = compositeOver(layers.pop() as Rgba, result);
	}
	return `rgb(${Math.round(result.r)}, ${Math.round(result.g)}, ${Math.round(result.b)})`;
}

/// "line-height: normal" is font-dependent (google sans: 1.33x); the
/// editor needs a concrete ratio or raw/rich modes drift apart —
/// measure the real line box when the computed value is "normal"
function resolveLineHeight(source: Element, cs: CSSStyleDeclaration): string {
	if (cs.lineHeight !== "normal") return cs.lineHeight;
	const probe = document.createElement("div");
	probe.textContent = "Mg";
	probe.style.cssText = `position: absolute; visibility: hidden;
		font: ${cs.font || `${cs.fontSize} ${cs.fontFamily}`};
		line-height: normal; padding: 0; border: 0; white-space: nowrap;`;
	(source.parentElement ?? document.body).appendChild(probe);
	const h = probe.getBoundingClientRect().height;
	probe.remove();
	return h > 0 ? `${h}px` : cs.lineHeight;
}

function mimicStyles(el: Editable): MimicStyles {
	const source = styleSource(el);
	const cs = getComputedStyle(source);
	const adjusted = ensureContrast(cs.color, resolveBackground(el));
	const back = parseColor(adjusted.backgroundColor);
	return {
		fontFamily: cs.fontFamily,
		fontSize: cs.fontSize,
		lineHeight: resolveLineHeight(source, cs),
		fontWeight: cs.fontWeight,
		fontStyle: cs.fontStyle,
		colorScheme: back !== null && luminance(back) < 0.5 ? "dark" : "light",
		...adjusted,
	};
}

/// write a value so framework-controlled inputs (React etc.) notice
function writeBack(el: Editable, text: string, html?: string) {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		const proto =
			el instanceof HTMLTextAreaElement
				? HTMLTextAreaElement.prototype
				: HTMLInputElement.prototype;
		const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
		if (setter) {
			setter.call(el, text);
		} else {
			el.value = text;
		}
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.dispatchEvent(new Event("change", { bubbles: true }));
		return;
	}
	// contenteditable (discord, google messages, ...): a synthetic paste
	// first — model-based editors (slate, lexical, prosemirror) consume
	// it through their own pipeline whether or not it's trusted — then
	// execCommand for plain contenteditables, raw dom as a last resort
	el.focus();
	document.execCommand("selectAll");
	// model-based editors (slate on discord, lexical, prosemirror, ck,
	// quill) must NEVER get raw dom writes: text the framework doesn't
	// know about becomes a ghost that bricks the composer
	const frameworkCE =
		el.closest(
			"[data-slate-editor], [data-lexical-editor], .ProseMirror, .ql-editor, .ck-editor__editable, [data-slate-node]",
		) !== null;
	// ckeditor CRASHES on synthetic beforeinput (it dereferences the
	// event's target ranges, which untrusted events lack); its reliable
	// channel is execCommand's trusted beforeinput
	const fragileBeforeInput = el.closest(".ck-editor__editable") !== null;
	// slate (discord) ignores synthetic pastes when native beforeinput
	// is supported, and its untrusted-DataTransfer reads are empty in
	// firefox; its reliable channel is a string-data insertText. Its
	// listener sits ON the editable node, so resolve it in BOTH
	// directions — react re-renders can leave us holding an ancestor,
	// and events dispatched above the listener never reach it
	const slateNode = ((): HTMLElement | null => {
		const up = el.closest("[data-slate-editor]");
		if (up instanceof HTMLElement) return up;
		const down = el.querySelector("[data-slate-editor]");
		return down instanceof HTMLElement ? down : null;
	})();
	// tests listen for these to see which stage carried the write
	const stage = (name: string) =>
		el.dispatchEvent(new CustomEvent("broetchen-stage", { detail: name }));
	const fallback = () => {
		stage("exec");
		document.execCommand("selectAll");
		const ok =
			text === ""
				? document.execCommand("delete")
				: html !== undefined
					? document.execCommand("insertHTML", false, html)
					: document.execCommand("insertText", false, text);
		if (!ok && !frameworkCE) {
			stage("raw");
			el.textContent = text;
			el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
		}
	};
	if (text === "") {
		fallback();
		return;
	}
	const dt = new DataTransfer();
	dt.setData("text/plain", text);
	if (html !== undefined) dt.setData("text/html", html);
	// the payload must ride the CONSTRUCTOR (a native slot): in a real
	// extension the content script is an isolated world, and an expando
	// clipboardData is invisible to the page through the xray boundary —
	// slate saw null, preventDefaulted anyway, and nothing was pasted
	const ev = new ClipboardEvent("paste", {
		bubbles: true,
		cancelable: true,
		clipboardData: dt,
	});
	if (ev.clipboardData === null) {
		try {
			Object.defineProperty(ev, "clipboardData", { value: dt });
		} catch {
			// neither path carried data; the fallback below handles it
		}
	}
	// frameworks sync the dom selection into their model ASYNC (via
	// selectionchange); pasting synchronously after selectAll makes
	// them paste at a stale collapsed selection — append instead of
	// replace (seen on chrome+slate). Give the sync a beat. Slate skips
	// the paste stages entirely: with native beforeinput support it
	// ignores synthetic pastes, and its firefox DataTransfer reads are
	// empty — its reliable channel is the string-data insertText.
	setTimeout(() => dispatchPaste(), 30);
	function dispatchPaste() {
	const before = fieldText(el);
	// success means the content changed AND didn't just get emptied: a
	// consumer that reads a protected (empty) DataTransfer may replace
	// the selection with nothing — firefox protects synthetic payloads
	// from page handlers, so that's a real failure mode
	const landed = () =>
		fieldText(el) !== before && fieldText(el).trim().length > 0;
	// stage 3: beforeinput insertText/insertParagraph carrying plain
	// STRING data — strings dodge firefox's DataTransfer read
	// protection entirely, and every model editor handles these (it's
	// how they process typing), so the content enters the MODEL — no
	// ghost dom, the composer stays healthy
	const insertTextStage = () => {
		stage("insertText");
		const node = slateNode ?? el;
		// an explicit dom range over the content: frameworks flush the
		// dom selection into their model when beforeinput arrives
		const sel = window.getSelection();
		if (sel !== null) {
			const range = document.createRange();
			range.selectNodeContents(node);
			sel.removeAllRanges();
			sel.addRange(range);
		}
		const lines = text.split("\n");
		lines.forEach((line, i) => {
			if (i > 0) {
				node.dispatchEvent(
					new InputEvent("beforeinput", {
						bubbles: true,
						cancelable: true,
						inputType: "insertParagraph",
					}),
				);
			}
			if (line !== "") {
				node.dispatchEvent(
					new InputEvent("beforeinput", {
						bubbles: true,
						cancelable: true,
						inputType: "insertText",
						data: line,
					}),
				);
			}
		});
		setTimeout(() => {
			if (!landed()) fallback();
		}, 80);
	};

	// stage 2: a beforeinput insertFromPaste whose DataTransfer rides a
	// NATIVE slot; slate/lexical/prosemirror consume this event (though
	// firefox may serve protected, empty reads — hence the next stage)
	const beforeInputStage = () => {
		stage("beforeinput");
		const dt2 = new DataTransfer();
		dt2.setData("text/plain", text);
		if (html !== undefined) dt2.setData("text/html", html);
		document.execCommand("selectAll");
		const init: InputEventInit & { dataTransfer: DataTransfer } = {
			bubbles: true,
			cancelable: true,
			inputType: "insertFromPaste",
			data: text,
			dataTransfer: dt2,
		};
		el.dispatchEvent(new InputEvent("beforeinput", init));
		setTimeout(() => {
			if (!landed()) insertTextStage();
		}, 80);
	};
	// slate routes straight to the string channel: with native
	// beforeinput support it ignores synthetic pastes, and its firefox
	// DataTransfer reads come back empty
	if (slateNode !== null) {
		insertTextStage();
		return;
	}
	stage("paste");
	el.dispatchEvent(ev);
	if (!ev.defaultPrevented) {
		// a model editor that ignored the paste must still get the
		// model-level channels before any raw dom write
		if (frameworkCE && !fragileBeforeInput) beforeInputStage();
		else fallback();
		return;
	}
	// defaultPrevented is no proof the editor received the data (a
	// handler that read null still prevents default); editors may
	// transform what they insert, so success is "the content changed"
	setTimeout(() => {
		if (!landed()) {
			if (fragileBeforeInput) fallback();
			else beforeInputStage();
		}
	}, 80);
	}
}

let bubbleEl: HTMLDivElement | null = null;
let bubbleTimer: number | undefined;

function showBubble(text: string, nearRect: DOMRect, sticky = false) {
	if (bubbleEl === null) {
		bubbleEl = document.createElement("div");
		bubbleEl.className = "broetchen-bubble";
		bubbleEl.style.cssText = `position: fixed; z-index: ${Z_INDEX};
			padding: 6px 12px; border-radius: 6px; background: #282C34ee;
			color: #e0e4ef; font: 13px system-ui, sans-serif; pointer-events: none;
			transition: opacity 0.25s; box-shadow: 0 2px 10px rgba(0,0,0,0.35);`;
		document.documentElement.appendChild(bubbleEl);
	}
	// [key] tokens render as little keycap chips, saving bubble width
	bubbleEl.textContent = "";
	for (const part of text.split(/(\[[^\]]+\])/)) {
		if (part.startsWith("[") && part.endsWith("]")) {
			const kbd = document.createElement("span");
			kbd.textContent = part.slice(1, -1);
			kbd.style.cssText = `display: inline-block; padding: 0 4px;
				margin: 0 2px; border: 1px solid rgba(224,228,239,0.4);
				border-radius: 4px; font: 11px ui-monospace, monospace;
				line-height: 16px; vertical-align: 1px;`;
			bubbleEl.appendChild(kbd);
		} else if (part !== "") {
			bubbleEl.appendChild(document.createTextNode(part));
		}
	}
	// measure first, then anchor above the editor's top right; when that
	// would leave the screen, overlap the editor's top right instead
	bubbleEl.style.top = "-9999px";
	bubbleEl.style.left = "0px";
	const box = bubbleEl.getBoundingClientRect();
	const left = Math.min(
		Math.max(nearRect.right - box.width, 4),
		innerWidth - box.width - 4,
	);
	let top = nearRect.top - box.height - 8;
	if (top < 4) {
		top = Math.max(4, Math.min(nearRect.top + 8, innerHeight - box.height - 4));
	}
	bubbleEl.style.left = `${left}px`;
	bubbleEl.style.top = `${top}px`;
	bubbleEl.style.opacity = "1";
	clearTimeout(bubbleTimer);
	// chooser prompts stay until the next keypress resolves them (the
	// resolution bubbles again, replacing this one)
	if (!sticky) {
		bubbleTimer = window.setTimeout(() => {
			if (bubbleEl) bubbleEl.style.opacity = "0";
		}, 1800);
	}
}

class Overlay {
	private iframe: HTMLIFrameElement;
	private visible = false;
	private ready = false;
	private pendingInit: HostMessage | null = null;
	private rafId: number | undefined;
	private panelEdge: "top" | "bottom" = "bottom";

	private port: MessagePort | null = null;
	private bootstrapTimer: number | undefined;

	/// sites sometimes swap the field node mid-session (wikipedia's
	/// search enhances itself on focus); resolve a live replacement by
	/// the stable fingerprint when the original left the dom
	private key: string | null;

	target(): Editable {
		if (this.el.isConnected) return this.el;
		if (this.key !== null) {
			for (const cand of document.querySelectorAll(
				"input, textarea, [contenteditable=true]",
			)) {
				if (
					isEditable(cand) &&
					cand.isConnected &&
					settingsKey(cand) === this.key
				) {
					this.el = cand;
					return cand;
				}
			}
		}
		return this.el;
	}

	constructor(private el: Editable) {
		this.key = settingsKey(el);
		this.iframe = document.createElement("iframe");
		this.iframe.src = EDITOR_URL;
		this.iframe.setAttribute("allowtransparency", "true");
		this.iframe.style.cssText = `position: fixed; border: none; margin: 0;
			padding: 0; z-index: ${Z_INDEX}; background: transparent;
			display: none;`;
		document.documentElement.appendChild(this.iframe);
		// editor traffic travels over a private MessageChannel port: some
		// pages starve window message events in the parent (and a port
		// can't be spoofed or snooped by the page). A port transfers only
		// once, so each attempt uses a fresh channel until the editor
		// adopts one and acks with ready.
		this.bootstrapTimer = window.setInterval(() => this.bootstrap(), 300);
		this.bootstrap();
	}

	private bootstrap() {
		if (this.port !== null) {
			clearInterval(this.bootstrapTimer);
			return;
		}
		const channel = new MessageChannel();
		channel.port1.onmessage = (event) => {
			if (this.port === null) {
				this.port = channel.port1;
				clearInterval(this.bootstrapTimer);
			}
			if (this.port === channel.port1) {
				this.onMessage(event.data as EditorMessage);
			}
		};
		this.iframe.contentWindow?.postMessage({ type: "broetchen-port" }, "*", [
			channel.port2,
		]);
	}

	private onMessage = (msg: EditorMessage) => {
		switch (msg.type) {
			case "broetchen-ready": {
				this.ready = true;
				if (this.pendingInit) {
					this.post(this.pendingInit);
					this.pendingInit = null;
					this.initialized = true;
				}
				break;
			}
			case "broetchen-view-ready": {
				this.show();
				break;
			}
			case "broetchen-panel-state": {
				this.panelOpen = msg.open;
				break;
			}
			case "broetchen-submit": {
				const dest = this.target();
				// writing into a contenteditable needs focusability
				if (dest instanceof HTMLElement) dest.inert = false;
				writeBack(dest, msg.text, msg.html);
				void saveSettings(this.el, msg.settings);
				if (msg.close) {
					this.hide();
				} else if (activeOverlay === this) {
					// re-arm after the write (and its verify fallback) settle
					setTimeout(() => {
						if (
							this.visible &&
							activeOverlay === this &&
							dest instanceof HTMLElement
						) {
							dest.inert = true;
							this.iframe.focus();
							this.iframe.contentWindow?.focus();
							this.post({ type: "broetchen-focus" });
						}
					}, 300);
					// submit-and-keep-editing: the write-back may have moved
					// focus (contenteditable); reclaim it
					this.iframe.focus();
					this.iframe.contentWindow?.focus();
					this.post({ type: "broetchen-focus" });
				}
				break;
			}
			case "broetchen-settings": {
				void saveSettings(this.el, msg.settings);
				break;
			}
			case "broetchen-close": {
				this.hide();
				break;
			}
			case "broetchen-bubble": {
				// anchor to the editor WINDOW; when the strip is on top but
				// the command line is closed, that band is invisible, so
				// the bubble may sit a strip lower and hug the editor
				let r = this.visible
					? this.iframe.getBoundingClientRect()
					: this.el.getBoundingClientRect();
				if (this.visible && this.panelEdge === "top" && !this.panelOpen) {
					r = new DOMRect(r.x, r.y + PANEL_STRIP_PX, r.width, r.height - PANEL_STRIP_PX);
				}
				showBubble(msg.text, r, msg.sticky ?? false);
				break;
			}
			case "broetchen-live": {
				// plain fields only: paste-model editors would churn
				const live = this.target();
				if (
					live instanceof HTMLTextAreaElement ||
					live instanceof HTMLInputElement
				) {
					const proto =
						live instanceof HTMLTextAreaElement
							? HTMLTextAreaElement.prototype
							: HTMLInputElement.prototype;
					const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
					if (set) set.call(live, msg.text);
					else live.value = msg.text;
					live.dispatchEvent(new Event("input", { bubbles: true }));
				}
				break;
			}
			case "broetchen-bubble-hide": {
				if (bubbleEl !== null) {
					clearTimeout(bubbleTimer);
					bubbleEl.style.opacity = "0";
				}
				break;
			}
			case "broetchen-layout": {
				// space w w toggles: growing while already grown shrinks back
				this.layout =
					msg.layout.mode === "fixed" && this.layout?.mode === "fixed"
						? null
						: msg.layout;
				break;
			}
		}
	};

	private post(msg: HostMessage) {
		this.port?.postMessage(msg);
	}

	private layout:
		| { mode: "fixed"; minWidth: number; minHeight: number }
		| { mode: "split"; multiline: boolean }
		| null = null;

	/// split view: place the editor beside the field so both stay
	/// visible, at the field's own size, re-evaluated as the field moves
	private splitPosition(rect: DOMRect, multiline: boolean) {
		const edW = rect.width;
		const edH = rect.height + PANEL_STRIP_PX;
		const sides = {
			top: {
				fits: rect.top >= edH,
				area: Math.max(rect.top, 0) * innerWidth,
				pos: { left: rect.left, top: rect.top - edH },
			},
			bottom: {
				fits: innerHeight - rect.bottom >= edH,
				area: Math.max(innerHeight - rect.bottom, 0) * innerWidth,
				pos: { left: rect.left, top: rect.bottom },
			},
			left: {
				fits: rect.left >= edW,
				area: Math.max(rect.left, 0) * innerHeight,
				pos: { left: rect.left - edW, top: rect.top },
			},
			right: {
				fits: innerWidth - rect.right >= edW,
				area: Math.max(innerWidth - rect.right, 0) * innerHeight,
				pos: { left: rect.right, top: rect.top },
			},
		};
		const order: (keyof typeof sides)[] = multiline
			? ["left", "right", "top", "bottom"]
			: ["top", "bottom", "left", "right"];
		const chosen =
			order.find((side) => sides[side].fits) ??
			order.reduce((best, side) =>
				sides[side].area > sides[best].area ? side : best,
			);
		return { ...sides[chosen].pos, width: edW, height: edH, side: chosen };
	}

	private reposition = () => {
		if (!this.visible) return;
		// win the focus war: a trapped page may have re-grabbed before
		// the guard was in place
		if (
			document.activeElement !== this.iframe &&
			document.activeElement !== document.body
		) {
			this.iframe.focus();
		}
		const rect = this.el.getBoundingClientRect();
		let edW = rect.width;
		let edH = rect.height;
		let edTop = rect.top;
		let edLeft = rect.left;
		// a field larger than the viewport (big web editors) can't be
		// covered whole; align with its VISIBLE part instead of clamping
		// the full-size window out of alignment
		if (this.layout === null) {
			const visTop = Math.max(rect.top, 0);
			const visBottom = Math.min(rect.bottom, innerHeight);
			if (visBottom - visTop >= 60 && visBottom - visTop < rect.height) {
				edTop = visTop;
				edH = visBottom - visTop;
			}
			const visLeft = Math.max(rect.left, 0);
			const visRight = Math.min(rect.right, innerWidth);
			if (visRight - visLeft >= 120 && visRight - visLeft < rect.width) {
				edLeft = visLeft;
				edW = visRight - visLeft;
			}
		}
		if (this.layout?.mode === "fixed") {
			// grow rightward, and upward unless the viewport lacks room
			edW = Math.max(edW, this.layout.minWidth);
			edH = Math.max(edH, this.layout.minHeight);
			edTop = rect.bottom - edH >= 0 ? rect.bottom - edH : rect.top;
		} else if (this.layout?.mode === "split") {
			const box = this.splitPosition(rect, this.layout.multiline);
			let top = Math.min(
				Math.max(box.top, 0),
				Math.max(innerHeight - box.height, 0),
			);
			const left = Math.max(Math.min(box.left, innerWidth - box.width), 0);
			// the strip goes on the side AWAY from the field, so the editor
			// region sits directly against it
			this.panelEdge = box.side === "top" ? "top" : "bottom";
			this.syncPanelEdge();
			this.iframe.style.left = `${left}px`;
			this.iframe.style.top = `${top}px`;
			this.iframe.style.width = `${Math.min(box.width, innerWidth)}px`;
			this.iframe.style.height = `${box.height}px`;
			this.rafId = requestAnimationFrame(this.reposition);
			return;
		}
		// the strip for the command line sits outside the editor's box,
		// below it, or above when there is no room; clamp fully on screen
		const spaceBelow = innerHeight - (edTop + edH);
		this.panelEdge = spaceBelow >= PANEL_STRIP_PX ? "bottom" : "top";
		this.syncPanelEdge();
		let top = this.panelEdge === "bottom" ? edTop : edTop - PANEL_STRIP_PX;
		const height = edH + PANEL_STRIP_PX;
		top = Math.min(Math.max(top, 0), Math.max(innerHeight - height, 0));
		const left = Math.max(Math.min(edLeft, innerWidth - edW), 0);
		this.iframe.style.left = `${left}px`;
		this.iframe.style.top = `${top}px`;
		this.iframe.style.width = `${Math.min(edW, innerWidth)}px`;
		this.iframe.style.height = `${height}px`;
		this.rafId = requestAnimationFrame(this.reposition);
	};

	/// the iframe stays hidden until the editor confirms the init took
	/// effect (view-ready) — showing earlier flashes an opaque white
	/// canvas while the color schemes still mismatch
	async open() {
		const text = fieldText(this.el);
		this.visible = true;
		if (!this.ready) {
			this.pendingInit = await this.initMessage(text);
		} else if (this.initialized) {
			this.post({
				type: "broetchen-sync",
				text,
				selection: fieldSelection(this.el) ?? undefined,
			});
		} else {
			this.post(await this.initMessage(text));
			this.initialized = true;
		}
	}

	private panelOpen = false;
	private sentPanelEdge: "top" | "bottom" | null = null;

	/// apps with focus traps (notion calendar's palette, brot-style
	/// focus reclaimers) yank focus back from the overlay and eat every
	/// key; while the editor is open, keep their focus handlers from
	/// seeing our focus steal and enforce it each frame
	private suppressFocus = (event: Event) => {
		if (!this.visible) return;
		if (event.target === this.iframe) return;
		event.stopImmediatePropagation();
	};

	private installFocusGuard() {
		for (const type of ["focusin", "focusout", "focus", "blur"]) {
			window.addEventListener(type, this.suppressFocus, true);
		}
	}

	private removeFocusGuard() {
		for (const type of ["focusin", "focusout", "focus", "blur"]) {
			window.removeEventListener(type, this.suppressFocus, true);
		}
	}

	/// the iframe's internal strip placement only changes when told;
	/// without this, flipping panelEdge host-side would misalign the
	/// editor region by a strip height
	private syncPanelEdge() {
		if (!this.initialized || this.sentPanelEdge === this.panelEdge) return;
		this.sentPanelEdge = this.panelEdge;
		this.post({ type: "broetchen-panel-edge", edge: this.panelEdge });
	}

	private show() {
		if (!this.visible) return;
		this.iframe.style.display = "block";
		// the field itself goes inert: pages that reclaim composer focus
		// in rAF/interval loops (discord-style) can't focus an inert
		// element, so the war never starts. Lifted for write-backs and
		// on hide.
		if (this.el instanceof HTMLElement) this.el.inert = true;
		this.installFocusGuard();
		this.reposition();
		// focusing into a display: none iframe is a no-op, so the editor's
		// own focus call during init did nothing; focus again now that the
		// frame is visible — element, frame window (firefox needs this
		// when several overlays exist), then the editor inside
		this.iframe.focus();
		this.iframe.contentWindow?.focus();
		this.post({ type: "broetchen-focus" });
	}

	private initialized = false;

	private async initMessage(text: string): Promise<HostMessage> {
		let daemonUrl: string | undefined;
		try {
			const stored = await browser.storage.local.get("broetchen:daemonUrl");
			const v = stored["broetchen:daemonUrl"];
			if (typeof v === "string") daemonUrl = v;
		} catch {
			// storage unavailable: use the editor's default
		}
		const styles = mimicStyles(this.el);
		// matching schemes on the element and the embedded root keep the
		// iframe's transparent regions transparent
		this.iframe.style.colorScheme = styles.colorScheme;
		return {
			type: "broetchen-init",
			text,
			styles,
			settings: await loadSettings(this.el),
			singleLine: this.el instanceof HTMLInputElement,
			panelEdge: this.panelEdge,
			selection: fieldSelection(this.el) ?? undefined,
			shortcut: customShortcut ?? undefined,
			daemonUrl,
		};
	}

	requestSubmit() {
		this.post({ type: "broetchen-submit-request" });
	}

	hide() {
		if (this.el instanceof HTMLElement) this.el.inert = false;
		this.removeFocusGuard();
		this.layout = null;
		this.visible = false;
		this.iframe.style.display = "none";
		if (this.rafId !== undefined) cancelAnimationFrame(this.rafId);
		// a slow async submit must not steal focus from an overlay the
		// user opened meanwhile
		if (activeOverlay === this) this.el.focus();
	}

	isVisible() {
		return this.visible;
	}
}

/// buffer history is intentionally per concrete element and per page
/// session: the hidden iframe keeps the editor state alive
const overlays = new WeakMap<Editable, Overlay>();
let activeOverlay: Overlay | null = null;

function openForFocused() {
	// the shortcut doubles as submit while the editor is open
	if (activeOverlay?.isVisible()) {
		activeOverlay.requestSubmit();
		return;
	}
	const active = document.activeElement;
	const el = isEditable(active) ? normalizeTarget(active) : active;
	if (!isEditable(el)) {
		showBubble("focus a text field first", new DOMRect(0, 0, 0, 0));
		return;
	}
	const rect = el.getBoundingClientRect();
	if (rect.width < 8 || rect.height < 8) {
		showBubble("field not visible", new DOMRect(0, 0, 0, 0));
		return;
	}
	let overlay = overlays.get(el);
	if (!overlay) {
		overlay = new Overlay(el);
		overlays.set(el, overlay);
	}
	activeOverlay = overlay;
	void overlay.open();
}

browser.runtime.onMessage.addListener((msg: { type?: string }) => {
	if (msg.type === "broetchen-open") openForFocused();
});

/// a content-script shortcut on top of the commands API: firefox caps
/// command shortcuts at two modifiers, so hyper-style keys (e.g. a
/// raycast super key) only work matched here; configured via the
/// extension's options page
let customShortcut: CustomShortcut | null = null;

async function loadShortcut() {
	try {
		const stored = await browser.storage.local.get("broetchen:shortcut");
		customShortcut =
			(stored["broetchen:shortcut"] as CustomShortcut | undefined) ?? null;
	} catch {
		customShortcut = null;
	}
}
void loadShortcut();
browser.storage.onChanged.addListener((changes, area) => {
	if (area === "local" && "broetchen:shortcut" in changes) {
		customShortcut =
			(changes["broetchen:shortcut"].newValue as CustomShortcut | undefined) ??
			null;
	}
});

window.addEventListener(
	"keydown",
	(event) => {
		const s = customShortcut;
		if (s === null) return;
		if (
			event.code === s.code &&
			event.metaKey === s.meta &&
			event.ctrlKey === s.ctrl &&
			event.altKey === s.alt &&
			event.shiftKey === s.shift
		) {
			event.preventDefault();
			event.stopPropagation();
			openForFocused();
		}
	},
	true,
);

// clicking the page outside the editor puts it away (state is kept)
document.addEventListener(
	"mousedown",
	() => {
		if (activeOverlay?.isVisible()) activeOverlay.hide();
	},
	true,
);
