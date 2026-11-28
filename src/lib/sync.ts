import { writable } from "svelte/store";
import { listen } from "@tauri-apps/api/event";
import { msg } from "$lib/message";
import { isTauri } from "$lib/platform";
import type { SyncStatus } from "../../src-tauri/bindings/SyncStatus";

/** current git sync status, drives the sync button icon */
export const syncStatus = writable<SyncStatus>("synced");

export function requestSync() {
	msg("gitSync").catch((e) => console.error("sync request failed", e));
}

export async function initSync(options: {
	onFilesChanged: () => void;
}): Promise<() => void> {
	if (!isTauri()) return () => {};

	msg("getGitStatus")
		.then((status) => syncStatus.set(status))
		.catch(() => {});

	const unlistenStatus = await listen<SyncStatus>("git-status", (event) => {
		syncStatus.set(event.payload);
	});
	const unlistenChanged = await listen("git-files-changed", () => {
		options.onFilesChanged();
	});

	return () => {
		unlistenStatus();
		unlistenChanged();
	};
}
