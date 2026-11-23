import { linter, type Diagnostic } from "@codemirror/lint";
import { previewStateField } from "./previewExtension";
import type { Severity } from "../../../src-tauri/bindings/Severity";
import type { Diagnostic as TypstDiagnostic } from "../../../src-tauri/bindings/Diagnostic";

export const previewLinter = linter(
	(view) => {
		const previewState = view.state.field(previewStateField);
		if (
			previewState.statusMap.type === "compileErr" &&
			previewState.statusMap.diags != null
		) {
			return previewState.statusMap.diags.flatMap((diag) => {
				let { append, seperate } = seperateHints(diag.hints);
				console.log("reloaded!");
				let message =
					append.length == 0
						? diag.message
						: `${diag.message}\n${append.join("\n")}`;
				const main: Diagnostic = {
					from: diag.range.start,
					to: diag.range.end,
					severity: mapSeverity(diag.severity),
					message,
				};
				return [main, ...seperate];
			});
		}
		return [];
	},
	{
		needsRefresh: (update) => {
			const prevField = update.startState.field(previewStateField);
			const nextField = update.state.field(previewStateField);
			return prevField !== nextField;
		},
		delay: 100,
		autoPanel: true,
	},
);
// seperates typst diagnostic hints into those that should be seperate
// diagnostics and those that should be appended to message
function seperateHints(hints: TypstDiagnostic["hints"]): {
	append: string[];
	seperate: Diagnostic[];
} {
	let append: string[] = [];
	let seperate: Diagnostic[] = [];
	for (let [message, range] of hints) {
		if (range == null) {
			append.push(message);
		} else {
			seperate.push({
				from: range.start,
				to: range.end,
				severity: "hint",
				message,
			});
		}
	}
	return { append, seperate };
}
function mapSeverity(severity: Severity): Diagnostic["severity"] {
	switch (severity) {
		case "Error":
			return "error";
		case "Warning":
			return "warning";
	}
}
