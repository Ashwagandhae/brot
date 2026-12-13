import type {
	PreviewerResult,
	SelectionHtmlResult,
	SourceChange,
	TypstPreviewer,
	Utf16Range,
} from "broetchen-typst-preview";

// 127.0.0.1, not localhost: firefox resolves localhost to ::1 first
// and the daemon binds only ipv4
export let daemonUrl = "http://127.0.0.1:4242/message";

export function setDaemonUrl(url: string) {
	daemonUrl = url;
}

type ServerResult =
	| { type: "ok"; message: { type: string; data: unknown } }
	| { type: "err"; error: string };

async function daemonMsg<T>(type: string, data: unknown): Promise<T> {
	const body = JSON.stringify({ type, data });
	let result: ServerResult;
	if (typeof browser !== "undefined" && browser.runtime?.sendMessage) {
		// in the real extension, fetch from the background script: host
		// permissions apply fully there in every engine
		const proxied = (await browser.runtime.sendMessage({
			type: "broetchen-daemon-fetch",
			url: daemonUrl,
			body,
		})) as { ok: boolean; result?: ServerResult; error?: string };
		if (!proxied.ok || proxied.result === undefined) {
			throw new Error(proxied.error ?? "daemon fetch failed");
		}
		result = proxied.result;
	} else {
		// test harness: plain page, direct fetch
		const response = await fetch(daemonUrl, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body,
		});
		result = (await response.json()) as ServerResult;
	}
	if (result.type === "err") throw new Error(result.error);
	return result.message.data as T;
}

/// previews through a locally running brot daemon
export class DaemonPreviewer implements TypstPreviewer {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(public editorViewId: string) {}

	private enqueue<T>(run: () => Promise<T>): Promise<T> {
		const next = this.queue.then(run);
		this.queue = next.catch(() => {});
		return next;
	}

	async updateSource(change: SourceChange): Promise<PreviewerResult> {
		return await this.enqueue(() =>
			daemonMsg("previewerUpdateSource", {
				change,
				editorViewId: this.editorViewId,
			}),
		);
	}

	async selectionHtml(
		range: Utf16Range,
		replace?: string,
	): Promise<SelectionHtmlResult> {
		return await this.enqueue(() =>
			daemonMsg("previewerSelectionHtml", {
				editorViewId: this.editorViewId,
				replace: replace ?? null,
				range,
			}),
		);
	}

	async closeEditorView(): Promise<void> {
		return await this.enqueue(() =>
			daemonMsg("previewerCloseEditorView", {
				editorViewId: this.editorViewId,
			}),
		);
	}
}

/// one cheap round trip to decide whether previews can work at all
export async function probeDaemon(): Promise<boolean> {
	const id = `broetchen-ext-probe-${Date.now()}`;
	try {
		const probe = new DaemonPreviewer(id);
		await probe.updateSource({ Replace: "" });
		await probe.closeEditorView();
		return true;
	} catch {
		return false;
	}
}
