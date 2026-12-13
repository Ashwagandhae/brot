browser.commands.onCommand.addListener(async (command) => {
	if (command !== "open-editor") return;
	const tabs = await browser.tabs.query({ active: true, currentWindow: true });
	const id = tabs[0]?.id;
	if (id !== undefined) {
		await browser.tabs.sendMessage(id, { type: "broetchen-open" });
	}
});

/// daemon requests proxied from the editor page: a background fetch
/// under host permissions is immune to the extension-page http and
/// mixed-content quirks that silently killed previews in the field
browser.runtime.onMessage.addListener(
	(msg: { type?: string; url?: string; body?: string }) => {
		if (msg.type !== "broetchen-daemon-fetch" || msg.url === undefined) {
			return undefined;
		}
		// loopback only: never let a page-influenced url reach elsewhere
		let host = "";
		try {
			host = new URL(msg.url).hostname;
		} catch {
			return Promise.resolve({ ok: false, error: "bad url" });
		}
		if (host !== "127.0.0.1" && host !== "localhost") {
			return Promise.resolve({ ok: false, error: "non-loopback daemon url" });
		}
		return fetch(msg.url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: msg.body,
		}).then(
			async (res) => ({ ok: true, result: await res.json() }),
			(err: unknown) => ({ ok: false, error: String(err) }),
		);
	},
);
