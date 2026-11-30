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
			return indexed.slice(start, end).map(({ index }) => ({
				indices: [],
				title: times[index],
				icon: null,
				payload: index,
				path: null,
				shortcut: null,
			}));
		},
	};
}

function diffChoice(
	minus: boolean,
	needle: string,
	index: number,
	matchIndex: number | null,
	detail: string,
): CommandChoice<number> {
	let indices: number[] = [];
	if (matchIndex != null) {
		for (let i = 0; i < needle.length; i++) {
			indices.push(i + matchIndex);
		}
	}
	return {
		indices: indices,
		title: detail,
		icon: minus ? "minus" : "plus",
		shortcut: null,
		payload: index,
		path: null,
	};
}
export function historyDiffProvider(
	entries: HistoryEntry[],
	minus: boolean,
): CommandProvider<number> {
	return {
		async search(search, start, end) {
			const needle = search.toLowerCase();
			const matches: CommandChoice<number>[] = entries
				.map((entry, index) => {
					const haystack = minus ? entry.removed : entry.added;
					if (haystack == "") return null;
					if (needle === "") {
						return diffChoice(
							minus,
							needle,
							index,
							null,
							haystack.split("\n")[0],
						);
					}
					const lineRes = haystack
						.split("\n")
						.map((line) => ({ line, matchIndex: line.indexOf(needle) }))
						.find(({ matchIndex }) => matchIndex != -1);
					if (lineRes == null) return null;
					let { line, matchIndex } = lineRes;
					return diffChoice(minus, needle, index, matchIndex, line);
				})
				.filter((x) => x != null);
			return matches.slice(start, end);
		},
	};
}
