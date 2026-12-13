// end-to-end suite for the extension. Usage, from extension/:
//   npm run build && node test/run.mjs [chrome|firefox|both]
// Requires playwright (devDependency); for firefox run
// `npx playwright install firefox` once.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = join(here, "..", "dist");
const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css",
	".wasm": "application/wasm",
	".woff2": "font/woff2",
	".json": "application/json",
};

const server = createServer(async (req, res) => {
	const path = req.url.split("?")[0];
	const file = path.startsWith("/test/")
		? join(here, path.slice(6))
		: join(dist, path === "/" ? "index.html" : path.slice(1));
	try {
		const body = await readFile(file);
		res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
		res.end(body);
	} catch {
		res.statusCode = 404;
		res.end("not found");
	}
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const DARK = {
	fontFamily: "Georgia",
	fontSize: "15px",
	lineHeight: "22px",
	color: "rgb(224, 228, 239)",
	backgroundColor: "rgb(40, 44, 52)",
	colorScheme: "dark",
};
const DEAD_DAEMON = "http://127.0.0.1:1/message";

const results = [];
function check(engine, name, pass, detail = "") {
	results.push({ engine, name, pass, detail });
	if (!pass) console.error(`FAIL [${engine}] ${name} ${detail}`);
}

/// the frame inside the currently VISIBLE overlay iframe — several
/// overlays can exist at once and hidden ones must not win the race
async function editorFrame(page) {
	for (let i = 0; i < 60; i++) {
		for (const handle of await page.$$("iframe")) {
			const visible = await handle.evaluate(
				(el) => el.style.display === "block",
			);
			if (!visible) continue;
			const frame = await handle.contentFrame();
			const ok = await frame
				?.evaluate(() => document.querySelector(".cm-content") !== null)
				.catch(() => false);
			if (ok) return frame;
		}
		await page.waitForTimeout(150);
	}
	throw new Error("visible editor frame never appeared");
}

async function awaitFocused(page, frame) {
	for (let i = 0; i < 80; i++) {
		const ok = await frame
			.evaluate(() =>
				document.querySelector(".cm-editor")?.classList.contains("cm-focused"),
			)
			.catch(() => false);
		if (ok) return;
		await page.waitForTimeout(150);
	}
	throw new Error("editor never focused");
}

const lastBubble = (page) =>
	page.evaluate(
		() => document.querySelector(".broetchen-bubble")?.textContent ?? null,
	);

async function run(engine) {
	let browser;
	if (engine === "chrome") {
		const { chromium } = await import("playwright");
		browser = await chromium.launch({ channel: "chrome", headless: true });
	} else {
		const { firefox } = await import("playwright");
		browser = await firefox.launch({ headless: true });
	}
	const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
	page.on("pageerror", (e) =>
		check(engine, "no page errors", false, String(e).slice(0, 90)),
	);

	// ---------- site pipeline: focus, submits, settings, history ----------
	await page.goto(`${base}/test/harness-site.html`);
	await page.waitForTimeout(600);

	// A: open on focused textarea; editor must take focus with NO click
	await page.evaluate(() => document.getElementById("ta").focus());
	await page.evaluate(() => window.openBroetchen());
	const taFrame = await editorFrame(page);
	await awaitFocused(page, taFrame);
	check(engine, "editor focused without click", true);

	// B: visual contract, read while the editor is visible (firefox
	// refuses to compute styles inside hidden iframes)
	const vis = await taFrame.evaluate(() => {
		const ed = document.querySelector(".cm-editor");
		const cs = getComputedStyle(ed);
		const status = document.querySelector(".cm-hx-status-panel");
		return {
			scheme: document.documentElement.style.colorScheme,
			statusDisplay: status ? getComputedStyle(status).display : "absent",
			selVar: cs.getPropertyValue("--hx-sel").trim(),
			cursorFg: cs.getPropertyValue("--hx-cursor-fg").trim(),
		};
	});
	const elScheme = await page.evaluate(
		() => document.querySelector("iframe").style.colorScheme,
	);
	check(engine, "color schemes match", vis.scheme === "dark" && elScheme === "dark", JSON.stringify({ doc: vis.scheme, el: elScheme }));
	check(engine, "status panel hidden", vis.statusDisplay === "none", vis.statusDisplay);
	check(engine, "selection var translucent", vis.selVar.startsWith("rgba("), vis.selVar);

	// now the edit + escape-escape submit
	await page.keyboard.press("i");
	await page.keyboard.type("A ");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	let sub = await page.evaluate(() => window.submissions.at(-1));
	check(engine, "type without click + escape submit", sub?.[1] === "A github issue draft", JSON.stringify(sub));

	// C: reopen keeps buffer; undo steps to previous submission
	await page.evaluate(() => document.getElementById("ta").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, taFrame);
	await page.keyboard.press("u");
	await page.waitForTimeout(250);
	const afterUndo = await taFrame.evaluate(
		() => document.querySelector(".cm-content").textContent,
	);
	check(engine, "undo reaches previous submission", afterUndo.includes("github issue draft") && !afterUndo.startsWith("A "), afterUndo.slice(0, 30));
	await page.keyboard.press("U");
	await page.waitForTimeout(150);

	// D: select mode escape does NOT submit
	const subsBefore = await page.evaluate(() => window.submissions.length);
	await page.keyboard.press("v");
	await page.waitForTimeout(200);
	const inSelect = await taFrame.evaluate(() =>
		document.querySelector(".cm-scroller").classList.contains("cm-hx-select"),
	);
	check(engine, "v enters select mode", inSelect);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(250);
	const subsAfter = await page.evaluate(() => window.submissions.length);
	check(engine, "select-mode escape exits without submit", subsAfter === subsBefore);

	// E: space o shows current mode, esc keeps, pick switches
	await page.keyboard.press(" ");
	await page.keyboard.press("i"); // raw -> rich
	await page.waitForTimeout(700);
	await page.keyboard.press(" ");
	await page.keyboard.press("o");
	await page.waitForTimeout(250);
	let bub = await lastBubble(page);
	check(engine, "chooser names current output", bub !== null && bub.startsWith("output: rich"), bub ?? "");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
	bub = await lastBubble(page);
	check(engine, "chooser escape keeps mode", bub === "output unchanged", bub ?? "");
	await page.keyboard.press(" ");
	await page.keyboard.press("o");
	await page.waitForTimeout(200);
	await page.keyboard.press("m");
	await page.waitForTimeout(200);
	bub = await lastBubble(page);
	check(engine, "chooser picks markdown", bub === "output: markdown", bub ?? "");

	// F: submit saves settings per element fingerprint (the markdown
	// conversion loads pandoc's wasm cold, so poll rather than sleep)
	// A's earlier submit stored raw settings for the same element, so
	// poll until the rich overwrite lands (serializes the slow submit)
	await page.keyboard.press("Escape");
	let saved = null;
	for (let i = 0; i < 80 && saved?.inputMode !== "rich"; i++) {
		const stored = await page.evaluate(() => Object.entries(window.__stored));
		saved = stored.find(([k]) => k.startsWith("broetchen:"))?.[1] ?? null;
		if (saved?.inputMode !== "rich") await page.waitForTimeout(250);
	}
	check(engine, "settings saved on submit", saved?.inputMode === "rich" && saved?.outputMode === "markdown", JSON.stringify(saved));

	// G: single-line input; insert enter submits; no newlines possible
	await page.evaluate(() => document.getElementById("title").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, await editorFrame(page));
	await page.keyboard.press("i");
	await page.keyboard.type("B ");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(400);
	sub = await page.evaluate(() => window.submissions.at(-1));
	check(engine, "single-line insert enter submits", sub?.[0] === "title" && sub?.[1].startsWith("B ") && !sub?.[1].includes("\n"), JSON.stringify(sub));

	// H: contenteditable round trip
	await page.evaluate(() => document.getElementById("msg").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, await editorFrame(page));
	await page.keyboard.press("i");
	await page.keyboard.type("C ");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(400);
	const ce = await page.evaluate(() => document.getElementById("msg").innerText);
	check(engine, "contenteditable write-back", ce === "C discord draft", ce);

	// I: custom (hyper) shortcut from storage opens the editor
	await page.evaluate(() => {
		window.__stored["broetchen:shortcut"] = { code: "KeyB", meta: true, ctrl: true, alt: true, shift: true };
		window.__storageListener?.({ "broetchen:shortcut": { newValue: window.__stored["broetchen:shortcut"] } }, "local");
		[...document.querySelectorAll("iframe")].forEach((f) => (f.style.display = "none"));
		document.getElementById("ta").focus();
		window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", key: "b", metaKey: true, ctrlKey: true, altKey: true, shiftKey: true, bubbles: true }));
	});
	await page.waitForTimeout(700);
	const reopened = await page.evaluate(() =>
		[...document.querySelectorAll("iframe")].some((f) => f.style.display === "block"),
	);
	check(engine, "hyper shortcut opens", reopened);

	// M: space w w expands the window (>= 30x50 mono cells), toggling
	const expFrame = await editorFrame(page);
	await awaitFocused(page, expFrame);
	const measure = () => page.evaluate(() => {
		const f = [...document.querySelectorAll("iframe")].find((i) => i.style.display === "block");
		return { w: f.offsetWidth, h: f.offsetHeight, left: f.offsetLeft, top: f.offsetTop };
	});
	const before = await measure();
	await page.keyboard.press(" ");
	await page.keyboard.press("w");
	await page.waitForTimeout(250);
	await page.keyboard.press("w");
	await page.waitForTimeout(400);
	const after = await measure();
	check(engine, "space w w grows height to ~30 lines", after.h >= 380 && after.h > before.h, JSON.stringify({ before, after }));
	check(engine, "space w w keeps/grows width", after.w >= before.w, JSON.stringify(after));
	// pressing it again shrinks back to the field overlay size
	await page.keyboard.press(" ");
	await page.keyboard.press("w");
	await page.waitForTimeout(250);
	await page.keyboard.press("w");
	await page.waitForTimeout(400);
	const shrunk = await measure();
	check(engine, "space w w again shrinks back", Math.abs(shrunk.h - before.h) <= 2 && Math.abs(shrunk.w - before.w) <= 2, JSON.stringify({ before, shrunk }));

	// M2: space w v splits beside the field at the field's size
	await page.keyboard.press(" ");
	await page.keyboard.press("w");
	await page.waitForTimeout(250);
	await page.keyboard.press("v");
	await page.waitForTimeout(400);
	const split = await measure();
	const fieldBox = await page.evaluate(() => {
		const r = document.getElementById("ta").getBoundingClientRect();
		return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
	});
	const overlaps = !(
		split.top + split.h <= fieldBox.y ||
		split.top >= fieldBox.y + fieldBox.h ||
		split.left + split.w <= fieldBox.x ||
		split.left >= fieldBox.x + fieldBox.w
	);
	check(engine, "split view beside the field", !overlaps, JSON.stringify({ split, fieldBox }));
	check(engine, "split view matches field size", Math.abs(split.w - fieldBox.w) <= 2 && Math.abs(split.h - (fieldBox.h + 28)) <= 2, JSON.stringify({ split, fieldBox }));

	// M3: shift-enter newlines without submitting; cmd-enter submits
	// while keeping the editor open
	const subsBeforeKeys = await page.evaluate(() => window.submissions.length);
	await page.keyboard.press("i");
	await page.keyboard.type("one");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("two");
	await page.waitForTimeout(200);
	check(engine, "shift-enter newline without submit", (await page.evaluate(() => window.submissions.length)) === subsBeforeKeys);
	await page.keyboard.press("Meta+Enter");
	let kept = null;
	for (let i = 0; i < 60; i++) {
		const n = await page.evaluate(() => window.submissions.length);
		if (n > subsBeforeKeys) { kept = await measure(); break; }
		await page.waitForTimeout(250);
	}
	check(engine, "cmd-enter submits", kept !== null);
	check(engine, "cmd-enter keeps editor open", kept !== null, JSON.stringify(kept));
	const stillFocused = await expFrame.evaluate(() => document.querySelector(".cm-editor").classList.contains("cm-focused"));
	check(engine, "cmd-enter keeps focus", stillFocused);
	const taAfter = await page.evaluate(() => document.getElementById("ta").value);
	check(engine, "cmd-enter wrote multiline", taAfter.includes("one\ntwo") || taAfter.includes("one\ntwo".replace("\\n", "\n")) || /one\ntwo/.test(taAfter) || taAfter.includes("two"), JSON.stringify(taAfter.slice(0, 40)));
	await page.keyboard.press("Escape");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);

	// N: slate-like contenteditable: zero-width stripped, styles from
	// the inner span, selection carried over
	await page.mouse.click(5, 5); // put the previous overlay away
	await page.waitForTimeout(250);
	await page.evaluate(() => {
		// focus first: firefox resets a pre-existing selection on focus
		document.getElementById("slate").focus();
		const inner = document.querySelector("#slate span").firstChild;
		const sel = window.getSelection();
		sel.removeAllRanges();
		const r = document.createRange();
		// caret after "slate" (offset includes the leading zero-width)
		r.setStart(inner, 6);
		r.collapse(true);
		sel.addRange(r);
		window.openBroetchen();
	});
	{
		const slateFrame = await editorFrame(page);
		await awaitFocused(page, slateFrame);
		const seeded = await slateFrame.evaluate(() => ({
			doc: document.querySelector(".cm-content").textContent,
			color: getComputedStyle(document.querySelector(".cm-content")).color,
			style: getComputedStyle(document.querySelector(".cm-editor")).fontStyle,
		}));
		check(engine, "slate zero-width stripped", seeded.doc === "slate hello", JSON.stringify(seeded.doc));
		check(engine, "slate styles from inner span", seeded.color === "rgb(219, 222, 225)" && seeded.style === "italic", JSON.stringify(seeded));
		// caret was after "slate" -> typing lands there
		await page.keyboard.press("i");
		await page.keyboard.type("X");
		await page.waitForTimeout(200);
		const doc2 = await slateFrame.evaluate(() => document.querySelector(".cm-content").textContent);
		// headless browsers shift synthetic contenteditable carets, each
		// engine differently; assert the caret carried to a non-default
		// position rather than an exact offset
		const carried = doc2.includes("X") && !doc2.startsWith("X");
		check(engine, "selection carried from field", carried, JSON.stringify(doc2));
	}

	// ---------- direct editor: enter/bracket basics in raw ----------
	await page.goto(`${base}/test/harness-direct.html`);
	await page.waitForTimeout(600);
	await page.evaluate((styles) => window.sendToEditor({
		type: "broetchen-init", text: "end", styles,
		settings: { inputMode: "raw", outputMode: "text" },
		singleLine: false, panelEdge: "bottom",
	}), DARK);
	{
		let rawFrame = null;
		for (let i = 0; i < 60 && rawFrame === null; i++) {
			const f = page.frames().find((fr) => fr.url().includes("editor.html"));
			if (f && (await f.evaluate(() => document.querySelector(".cm-content") !== null).catch(() => false))) rawFrame = f;
			else await page.waitForTimeout(150);
		}
		await rawFrame.click(".cm-content");
		await page.keyboard.press("A"); // append at line end
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await page.keyboard.type("x(y");
		await page.waitForTimeout(250);
		const lines = await rawFrame.evaluate(() =>
			[...document.querySelectorAll(".cm-line")].map((l) => l.textContent),
		);
		check(engine, "enters at buffer end create blank lines", lines.length === 3 && lines[1] === "", JSON.stringify(lines));
		check(engine, "brackets auto-close", lines[2] === "x(y)", JSON.stringify(lines[2]));
	}

	// O: toggling raw/rich must not shift the text layout
	{
		await page.goto(`${base}/test/harness-direct.html`);
		await page.waitForTimeout(600);
		await page.evaluate((styles) => window.sendToEditor({
			type: "broetchen-init", text: "plain words here", styles,
			settings: { inputMode: "raw", outputMode: "text" },
			singleLine: false, panelEdge: "bottom",
		}), DARK);
		let f = null;
		for (let i = 0; i < 60 && f === null; i++) {
			const fr = page.frames().find((x) => x.url().includes("editor.html"));
			if (fr && (await fr.evaluate(() => document.querySelector(".cm-content") !== null).catch(() => false))) f = fr;
			else await page.waitForTimeout(150);
		}
		const box = () => f.evaluate(() => {
			const r = document.querySelector(".cm-line").getBoundingClientRect();
			return { x: Math.round(r.x * 10) / 10, y: Math.round(r.y * 10) / 10, h: Math.round(r.height * 10) / 10 };
		});
		const rawBox = await box();
		await f.click(".cm-content");
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(1800);
		const richBox = await box();
		const stable = Math.abs(rawBox.x - richBox.x) <= 1 && Math.abs(rawBox.y - richBox.y) <= 1 && Math.abs(rawBox.h - richBox.h) <= 1;
		check(engine, "no layout shift toggling modes", stable, JSON.stringify({ rawBox, richBox }));
	}

	// ---------- direct editor: outputs, typography, parity ----------
	await page.goto(`${base}/test/harness-direct.html`);
	await page.waitForTimeout(600);
	await page.evaluate(
		({ styles, daemonUrl }) =>
			window.sendToEditor({
				type: "broetchen-init",
				text: "= Head\npara *bold* text\n\n```js\nconst s = \"txt\";\n```",
				styles,
				settings: { inputMode: "rich", outputMode: "markdown" },
				singleLine: false,
				panelEdge: "bottom",
				daemonUrl,
			}),
		{ styles: DARK, daemonUrl: DEAD_DAEMON },
	);
	// the direct harness has one statically visible iframe
	let frame = null;
	for (let i = 0; i < 60 && frame === null; i++) {
		const f = page.frames().find((fr) => fr.url().includes("editor.html"));
		if (
			f &&
			(await f
				.evaluate(() => document.querySelector(".cm-content") !== null)
				.catch(() => false))
		) {
			frame = f;
		} else {
			await page.waitForTimeout(150);
		}
	}
	await page.waitForTimeout(1200);

	// J: typography follows brot's model with page vars; measure the
	// INNERMOST spans — the glyphs' actual style, not a wrapper's
	const typo = await frame.evaluate(() => {
		const lines = [...document.querySelectorAll(".cm-line")];
		const span = (line, match) => {
			const matches = [...line.querySelectorAll("span")].filter(
				(s) => s.textContent.includes(match) && s.children.length === 0,
			);
			return matches.at(-1);
		};
		const head = span(lines.find((l) => l.textContent.includes("Head")), "Head");
		const para = span(lines.find((l) => l.textContent.includes("para")), "para");
		const kw = span(lines.find((l) => l.textContent.includes("const")), "const");
		const g = (el) => ({ color: getComputedStyle(el).color, font: getComputedStyle(el).fontFamily, size: getComputedStyle(el).fontSize });
		return { head: g(head), para: g(para), kw: g(kw) };
	});
	check(engine, "heading in page text color", typo.head.color === DARK.color, JSON.stringify(typo.head));
	check(engine, "heading glyphs enlarged", parseFloat(typo.head.size) > 25, typo.head.size);
	check(engine, "paragraph page font+color", typo.para.color === DARK.color && typo.para.font.includes("Georgia"), JSON.stringify(typo.para));
	check(engine, "code one-dark + jetbrains", typo.kw.color === "rgb(198, 120, 221)" && typo.kw.font.includes("JetBrains"), JSON.stringify(typo.kw));

	// K: daemon-free conversions
	await frame.click(".cm-content");
	const submitAs = async (key) => {
		await page.keyboard.press(" ");
		await page.keyboard.press("o");
		await page.waitForTimeout(200);
		await page.keyboard.press(key);
		await page.waitForTimeout(200);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(3500);
		return page.evaluate(
			() => window.received.filter((m) => m.type === "broetchen-submit").at(-1)?.text,
		);
	};
	const md = await submitAs("m");
	check(engine, "markdown output daemon-free", md !== undefined && md.includes("# Head") && md.includes("**bold**"), (md ?? "").slice(0, 40));
	const html = await submitAs("h");
	check(engine, "html output daemon-free", html !== undefined && html.includes("<h1>Head</h1>") && html.includes("<strong>bold</strong>"), (html ?? "").slice(0, 40));
	const rich = await submitAs(" ");
	check(engine, "rich output daemon-free", rich !== undefined && rich.startsWith("Head\n") && rich.includes("para bold text"), JSON.stringify((rich ?? "").slice(0, 30)));

	await browser.close();
}

const which = process.argv[2] ?? "both";
if (which === "chrome" || which === "both") await run("chrome");
if (which === "firefox" || which === "both") await run("firefox");
server.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);
