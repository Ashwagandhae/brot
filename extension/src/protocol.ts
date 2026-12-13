/// messages between the content script (parent page) and the editor iframe

export type InputMode = "raw" | "rich";
export type OutputMode = "text" | "rich" | "markdown" | "html" | "typst";

export interface ElementSettings {
	inputMode: InputMode;
	outputMode: OutputMode;
}

export interface MimicStyles {
	fontFamily: string;
	fontSize: string;
	lineHeight: string;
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
	  }
	| { type: "broetchen-sync"; text: string }
	| { type: "broetchen-focus" };

/// editor iframe -> content script
export type EditorMessage =
	| { type: "broetchen-ready" }
	| { type: "broetchen-view-ready" }
	| { type: "broetchen-submit"; text: string; settings: ElementSettings }
	| { type: "broetchen-close" }
	| { type: "broetchen-bubble"; text: string };

export const PANEL_STRIP_PX = 28;
