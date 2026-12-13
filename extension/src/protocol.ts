/// messages between the content script (parent page) and the editor iframe

export type InputMode = "raw" | "rich";
export type OutputMode =
	| "text"
	| "rich"
	| "plain"
	| "markdown"
	| "html"
	| "typst";

export interface ElementSettings {
	inputMode: InputMode;
	outputMode: OutputMode;
}

export interface MimicStyles {
	fontFamily: string;
	fontSize: string;
	lineHeight: string;
	/// decorations carry over for visual consistency (a bold field
	/// stays bold in the editor)
	fontWeight?: string;
	fontStyle?: string;
	color: string;
	backgroundColor: string;
	/// both sides of the iframe boundary must declare the same scheme,
	/// or the browser paints the iframe's transparent canvas opaque white
	colorScheme: "light" | "dark";
}

/// content script -> editor iframe
export type HostMessage =
	| {
			type: "broetchen-init";
			text: string;
			styles: MimicStyles;
			settings: ElementSettings;
			singleLine: boolean;
			panelEdge: "top" | "bottom";
			daemonUrl?: string;
			selection?: FieldSelection;
			shortcut?: CustomShortcut;
	  }
	| { type: "broetchen-sync"; text: string; selection?: FieldSelection }
	| { type: "broetchen-panel-edge"; edge: "top" | "bottom" }
	| { type: "broetchen-submit-request" }
	| { type: "broetchen-focus" };

/// editor iframe -> content script
export type EditorMessage =
	| { type: "broetchen-ready" }
	| { type: "broetchen-view-ready" }
	/// whether the command line (select:/: prompt) is currently showing
	| { type: "broetchen-panel-state"; open: boolean }
	| {
			type: "broetchen-submit";
			text: string;
			/// present for rich output: contenteditable targets receive it
			/// as the text/html paste flavor (gmail-style formatted insert)
			html?: string;
			settings: ElementSettings;
			/// cmd+enter submits while keeping the editor open
			close: boolean;
	  }
	| { type: "broetchen-close" }
	/// sent whenever input/output mode changes, so settings persist
	/// even without a submit
	| { type: "broetchen-settings"; settings: ElementSettings }
	| {
			type: "broetchen-layout";
			layout:
				| { mode: "fixed"; minWidth: number; minHeight: number }
				| { mode: "split"; multiline: boolean };
	  }
	| { type: "broetchen-bubble"; text: string; sticky?: boolean }
	| { type: "broetchen-bubble-hide" }
	/// debounced doc mirror while editing, for live search dropdowns
	| { type: "broetchen-live"; text: string };

/// any-modifier shortcut (hyper keys included), matched manually
export interface CustomShortcut {
	code: string;
	meta: boolean;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
}

export interface FieldSelection {
	anchor: number;
	head: number;
}

export const PANEL_STRIP_PX = 28;
