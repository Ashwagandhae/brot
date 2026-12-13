browser.commands.onCommand.addListener(async (command) => {
	if (command !== "open-editor") return;
	const tabs = await browser.tabs.query({ active: true, currentWindow: true });
	const id = tabs[0]?.id;
	if (id !== undefined) {
		await browser.tabs.sendMessage(id, { type: "broetchen-open" });
	}
});
