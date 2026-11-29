import * as chrono from "chrono-node";
import type { HistoryEntry } from "../../src-tauri/bindings/HistoryEntry";
import type { CommandChoice, CommandProvider } from "./command";

function formatCommitTime(timeMs: number, seconds: boolean): string {
	const date = new Date(timeMs);
	const includeYear = date.getFullYear() !== new Date().getFullYear();

	const parts = new Intl.DateTimeFormat(undefined, {
		...(includeYear ? { year: "numeric" as const } : {}),
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		hourCycle: "h23",
		...(seconds ? { second: "2-digit" as const } : {}),
	}).formatToParts(date);

	return parts
		.map((p) => (p.type === "hour" ? String(Number(p.value)) : p.value))
		.join("");
}

export function formatCommitTimes(entries: HistoryEntry[]): string[] {
	const labels = entries.map((entry) => formatCommitTime(entry.timeMs, false));
	return labels.map((label, i) =>
		labels[i - 1] === label || labels[i + 1] === label
			? formatCommitTime(entries[i].timeMs, true)
			: label,
	);
}

function choice(
	time: string,
	index: number,
	detail?: string,
): CommandChoice<number> {
	return {
		indices: [],
		title: detail == null || detail === "" ? time : `${time} · ${detail}`,
		icon: null,
		shortcut: null,
		payload: index,
		path: null,
	};
}

export function historyDateProvider(
	entries: HistoryEntry[],
	direction: "before" | "after",
): CommandProvider<number> {
	const times = formatCommitTimes(entries);
	return {
		async search(search, start, end) {
			const date = chrono.parseDate(search);
			// entries come newest first
			let indexed = entries.map((entry, index) => ({ entry, index }));
			if (date != null) {
				const time = date.getTime();
				indexed = indexed.filter(({ entry }) =>
					direction === "before" ? entry.timeMs <= time : entry.timeMs >= time,
				);
			}
			if (direction === "after") indexed = indexed.toReversed();
			return indexed
				.slice(start, end)
				.map(({ index }) => choice(times[index], index));
		},
	};
}

export function historyDiffProvider(
	entries: HistoryEntry[],
	minus: boolean,
): CommandProvider<number> {
	const times = formatCommitTimes(entries);
	return {
		async search(search, start, end) {
			const needle = search.toLowerCase();
			const matches: CommandChoice<number>[] = [];
			entries.forEach((entry, index) => {
				const haystack = minus ? entry.removed : entry.added;
				if (needle === "") {
					matches.push(choice(times[index], index, haystack.split("\n")[0]));
					return;
				}
				const line = haystack
					.split("\n")
					.find((line) => line.toLowerCase().includes(needle));
				if (line == null) return;
				matches.push(choice(times[index], index, line.trim()));
			});
			return matches.slice(start, end);
		},
	};
}
