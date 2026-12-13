const KEY = "broetchen:shortcut";

interface CustomShortcut {
	code: string;
	meta: boolean;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
}

const capture = document.getElementById("capture") as HTMLInputElement;
const clear = document.getElementById("clear") as HTMLButtonElement;

function label(s: CustomShortcut): string {
	const parts = [];
	if (s.ctrl) parts.push("Ctrl");
	if (s.alt) parts.push("Alt");
	if (s.shift) parts.push("Shift");
	if (s.meta) parts.push("Cmd");
	parts.push(s.code.replace(/^Key|^Digit/, ""));
	return parts.join("+");
}

async function show() {
	const stored = await browser.storage.local.get(KEY);
	const s = stored[KEY] as CustomShortcut | undefined;
	capture.value = s ? label(s) : "";
}
void show();

capture.addEventListener("keydown", (event) => {
	event.preventDefault();
	// a bare modifier isn't a complete shortcut yet
	if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
	const shortcut: CustomShortcut = {
		code: event.code,
		meta: event.metaKey,
		ctrl: event.ctrlKey,
		alt: event.altKey,
		shift: event.shiftKey,
	};
	void browser.storage.local.set({ [KEY]: shortcut }).then(show);
});

clear.addEventListener("click", () => {
	void browser.storage.local.remove(KEY).then(show);
});
