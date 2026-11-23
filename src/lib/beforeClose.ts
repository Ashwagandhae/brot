import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "./platform";
import type { UnlistenFn } from "@tauri-apps/api/event";

export async function onBeforeClose(
	handler: () => Promise<void>,
): Promise<UnlistenFn | null> {
	if (isTauri()) {
		let win = getCurrentWindow();
		console.log("registering onCloseRequested");
		let unlisten = win.onCloseRequested(async (event) => {
			console.log("close requested");

			event.preventDefault();

			try {
				await handler();
			} finally {
				await win.destroy();
			}
		});
		return await unlisten;
	}
	return null;
}
