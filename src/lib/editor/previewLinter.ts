import {
	forEachDiagnostic,
	linter,
	setDiagnosticsEffect,
	type Diagnostic,
} from "@codemirror/lint";
import { StateField, type EditorState } from "@codemirror/state";
import { showTooltip, type Tooltip } from "@codemirror/view";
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
		// diagnostics under the caret are already shown by
		// diagnosticCursorTooltip; don't duplicate them on hover
		tooltipFilter: (diagnostics, state) => {
			const head = state.selection.main.head;
			return diagnostics.filter(
				(diagnostic) => head < diagnostic.from || head > diagnostic.to,
			);
		},
	},
);
// shows diagnostics under the caret as a tooltip, like helix does when
// the cursor moves onto a diagnostic (hover tooltips still work too)
export const diagnosticCursorTooltip = StateField.define<readonly Tooltip[]>({
	create: getCursorDiagnosticTooltips,

	update(tooltips, tr) {
		if (
			!tr.docChanged &&
			!tr.selection &&
			!tr.effects.some((e) => e.is(setDiagnosticsEffect))
		) {
			return tooltips;
		}
		return getCursorDiagnosticTooltips(tr.state);
	},

	provide: (f) => showTooltip.computeN([f], (state) => state.field(f)),
});

function getCursorDiagnosticTooltips(state: EditorState): readonly Tooltip[] {
	const head = state.selection.main.head;

	const found: { diagnostic: Diagnostic; from: number }[] = [];
	forEachDiagnostic(state, (diagnostic, from, to) => {
		if (head >= from && head <= to) {
			found.push({ diagnostic, from });
		}
	});

	if (found.length === 0) {
		return [];
	}

	return [
		{
			pos: Math.min(...found.map((entry) => entry.from)),
			above: true,
			strictSide: false,
			create: () => {
				const dom = document.createElement("div");
				dom.classList.add("cm-tooltip-lint");
				for (const { diagnostic } of found) {
					const item = document.createElement("div");
					item.classList.add(
						"cm-diagnostic",
						`cm-diagnostic-${diagnostic.severity}`,
					);
					item.textContent = diagnostic.message;
					dom.appendChild(item);
				}
				return { dom };
			},
		},
	];
}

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
