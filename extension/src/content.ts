import { finder } from "@medv/finder";
import { ensureContrast, luminance, parseColor } from "./colors";
import {
	PANEL_STRIP_PX,
	type EditorMessage,
	type ElementSettings,
	type HostMessage,
	type MimicStyles,
} from "./protocol";

type Editable = HTMLTextAreaElement | HTMLInputElement | HTMLElement;

const EDITOR_URL = browser.runtime.getURL("editor.html");
const EDITOR_ORIGIN = new URL(EDITOR_URL).origin;
const Z_INDEX = "2147483646";

const DEFAULT_SETTINGS: ElementSettings = {
	inputMode: "raw",
	outputMode: "text",
};

function isEditable(el: Element | null): el is Editable {
	if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
	if (el instanceof HTMLInputElement) {
		return (
			(el.type === "text" || el.type === "") && !el.readOnly && !el.disabled
		);
	}
	return el instanceof HTMLElement && el.isContentEditable;
}

/// the field's current plain text, whatever kind of field it is
function fieldText(el: Editable): string {
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
		return el.value;
	}
	// innerText renders \n for line/paragraph breaks; a lone trailing
	// newline is just the last block's terminator
	return el.innerText.replace(/\n$/, "");
}

/// zapper-style stable key for "the same part of the UI" across reloads
function settingsKey(el: Editable): string | null {
	try {
		const selector = finder(el, {
			root: document.body,
			timeoutMs: 300,
		});
		return `broetchen:${location.origin}:${selector}`;
	} catch {
		const name = el.getAttribute("name") ?? el.id;
		return name ? `broetchen:${location.origin}:named:${name}` : null;
	}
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

/// fields are often transparent (e.g. google's search box); walk up to
/// the first ancestor that actually paints a background
function resolveBackground(el: Element): string {
	for (
		let node: Element | null = el;
		node !== null;
		node = node.parentElement
	) {
		const bg = getComputedStyle(node).backgroundColor;
		const parsed = parseColor(bg);
		if (parsed !== null && parsed.a >= 0.5) return bg;
	}
	// nothing painted anywhere (portal/popout layers): assume dark —
	// safer with light text, and real light sites paint backgrounds
	return "rgb(40, 44, 52)";
}

function mimicStyles(el: Editable): MimicStyles {
	const cs = getComputedStyle(el);
	const adjusted = ensureContrast(cs.color, resolveBackground(el));
	const back = parseColor(adjusted.backgroundColor);
	return {
		fontFamily: cs.fontFamily,
		fontSize: cs.fontSize,
		lineHeight: cs.lineHeight,
		colorScheme: back !== null && luminance(back) < 0.5 ? "dark" : "light",
		...adjusted,
	};
}

/// write a value so framework-controlled inputs (React etc.) notice
function writeBack(el: Editable, text: string) {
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
	// contenteditable (discord, google messages, ...): go through
	// execCommand so the edit runs the editor framework's beforeinput
	// pipeline and its model stays consistent
	el.focus();
	document.execCommand("selectAll");
	const ok = text === ""
		? document.execCommand("delete")
		: document.execCommand("insertText", false, text);
	if (!ok) {
		el.textContent = text;
		el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
	}
}

let bubbleEl: HTMLDivElement | null = null;
let bubbleTimer: number | undefined;

function showBubble(text: string, nearRect: DOMRect) {
	if (bubbleEl === null) {
		bubbleEl = document.createElement("div");
		bubbleEl.className = "broetchen-bubble";
		bubbleEl.style.cssText = `position: fixed; z-index: ${Z_INDEX};
			padding: 6px 12px; border-radius: 6px; background: #282C34ee;
			color: #e0e4ef; font: 13px system-ui, sans-serif; pointer-events: none;
			transition: opacity 0.25s; box-shadow: 0 2px 10px rgba(0,0,0,0.35);`;
		document.documentElement.appendChild(bubbleEl);
	}
	// measure first, then anchor above the editor's top right; when that
	// would leave the screen, overlap the editor's top right instead
	bubbleEl.textContent = text;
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
	bubbleTimer = window.setTimeout(() => {
		if (bubbleEl) bubbleEl.style.opacity = "0";
	}, 1800);
}

class Overlay {
	private iframe: HTMLIFrameElement;
	private visible = false;
	private ready = false;
	private pendingInit: HostMessage | null = null;
	private rafId: number | undefined;
	private panelEdge: "top" | "bottom" = "bottom";

	constructor(private el: Editable) {
		this.iframe = document.createElement("iframe");
		this.iframe.src = EDITOR_URL;
		this.iframe.setAttribute("allowtransparency", "true");
		this.iframe.style.cssText = `position: fixed; border: none; margin: 0;
			padding: 0; z-index: ${Z_INDEX}; background: transparent;
			display: none;`;
		document.documentElement.appendChild(this.iframe);
		window.addEventListener("message", this.onMessage);
	}

	private onMessage = (event: MessageEvent) => {
		if (event.source !== this.iframe.contentWindow) return;
		if (event.origin !== EDITOR_ORIGIN) return;
		const msg = event.data as EditorMessage;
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
			case "broetchen-submit": {
				writeBack(this.el, msg.text);
				void saveSettings(this.el, msg.settings);
				this.hide();
				break;
			}
			case "broetchen-close": {
				this.hide();
				break;
			}
			case "broetchen-bubble": {
				showBubble(msg.text, this.el.getBoundingClientRect());
				break;
			}
		}
	};

	private post(msg: HostMessage) {
		this.iframe.contentWindow?.postMessage(msg, EDITOR_ORIGIN);
	}

	private reposition = () => {
		if (!this.visible) return;
		const rect = this.el.getBoundingClientRect();
		// the strip for the command line sits outside the textarea's box,
		// below it, or above when there is no room; clamp fully on screen
		const spaceBelow = innerHeight - rect.bottom;
		this.panelEdge = spaceBelow >= PANEL_STRIP_PX ? "bottom" : "top";
		let top =
			this.panelEdge === "bottom" ? rect.top : rect.top - PANEL_STRIP_PX;
		const height = rect.height + PANEL_STRIP_PX;
		top = Math.min(Math.max(top, 0), Math.max(innerHeight - height, 0));
		this.iframe.style.left = `${Math.max(rect.left, 0)}px`;
		this.iframe.style.top = `${top}px`;
		this.iframe.style.width = `${Math.min(rect.width, innerWidth)}px`;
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
			this.post({ type: "broetchen-sync", text });
		} else {
			this.post(await this.initMessage(text));
			this.initialized = true;
		}
	}

	private show() {
		if (!this.visible) return;
		this.iframe.style.display = "block";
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
		};
	}

	hide() {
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
	const el = document.activeElement;
	if (!isEditable(el)) {
		showBubble(
			"broetchen: focus a textarea or text input first",
			new DOMRect(0, 0, 0, 0),
		);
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
interface CustomShortcut {
	code: string;
	meta: boolean;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
}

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
