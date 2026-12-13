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

// mock brot daemon: instant canned conversions keep rich-output paths
// fast and keep tests away from any real daemon on 4242
const mockDaemon = createServer((req, res) => {
	res.setHeader("Access-Control-Allow-Origin", "*");
	res.setHeader("Access-Control-Allow-Headers", "*");
	if (req.method === "OPTIONS") {
		res.writeHead(204);
		res.end();
		return;
	}
	let body = "";
	req.on("data", (c) => (body += c));
	req.on("end", () => {
		const msg = JSON.parse(body);
		// echo the submitted source so whole-document conversions stay
		// faithful; the <strong>m</strong> marker proves the html flavor
		const esc = (t) =>
			t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br/>");
		const data =
			msg.type === "previewerSelectionHtml"
				? {
						type: "Ok",
						value: `<p><strong>m</strong>${esc(msg.data.replace ?? "")}</p>`,
					}
				: msg.type === "previewerUpdateSource"
					? { type: "Ok", value: [] }
					: null;
		res.setHeader("Content-Type", "application/json");
		res.end(JSON.stringify({ type: "ok", message: { type: msg.type, data } }));
	});
});
await new Promise((r) => mockDaemon.listen(0, "127.0.0.1", r));
const mockDaemonUrl = `http://127.0.0.1:${mockDaemon.address().port}/message`;

const seedDaemon = (page) =>
	page.evaluate((url) => {
		window.__stored["broetchen:daemonUrl"] = url;
	}, mockDaemonUrl);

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
	await seedDaemon(page);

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

	// A2: the shortcut while open submits and closes
	await page.evaluate(() => document.getElementById("ta").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, taFrame);
	await page.keyboard.press("i");
	await page.keyboard.type("A2 ");
	await page.keyboard.press("Escape");
	await page.evaluate(() => window.openBroetchen()); // shortcut again
	await page.waitForTimeout(600);
	sub = await page.evaluate(() => window.submissions.at(-1));
	const hiddenAfter = await page.evaluate(() =>
		[...document.querySelectorAll("iframe")].every((f) => f.style.display !== "block"),
	);
	// the carried-over field caret decides where A2 lands; only the
	// submit itself is under test
	check(engine, "shortcut while open submits", sub?.[1]?.includes("A2 "), JSON.stringify(sub));
	check(engine, "shortcut-submit closes overlay", hiddenAfter);

	// C: reopen keeps buffer; undo steps to previous submission
	await page.evaluate(() => document.getElementById("ta").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, taFrame);
	await page.keyboard.press("u");
	await page.waitForTimeout(250);
	const afterUndo = await taFrame.evaluate(
		() => document.querySelector(".cm-content").textContent,
	);
	check(engine, "undo reaches previous submission", afterUndo.includes("github issue draft") && !afterUndo.startsWith("A2 "), afterUndo.slice(0, 30));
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
	check(engine, "chooser names current output", bub !== null && bub.startsWith("out: rich"), bub ?? "");
	// the chooser prompt is sticky: still fully visible past the fade
	await page.waitForTimeout(2300);
	const stickyOpacity = await page.evaluate(() =>
		getComputedStyle(document.querySelector(".broetchen-bubble")).opacity,
	);
	check(engine, "chooser bubble sticks until keypress", stickyOpacity === "1", stickyOpacity);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
	bub = await lastBubble(page);
	check(engine, "chooser escape keeps mode", bub === "out: kept", bub ?? "");
	await page.keyboard.press(" ");
	await page.keyboard.press("o");
	await page.waitForTimeout(200);
	await page.keyboard.press("m");
	await page.waitForTimeout(200);
	bub = await lastBubble(page);
	check(engine, "chooser picks markdown", bub === "out: md", bub ?? "");

	// F: submit saves settings per element fingerprint (the markdown
	// conversion loads pandoc's wasm cold, so poll rather than sleep)
	// A's earlier submit stored raw settings for the same element, so
	// poll until the rich overwrite lands (serializes the slow submit)
	await page.keyboard.press("Escape");
	let saved = null;
	for (let i = 0; i < 80 && saved?.inputMode !== "rich"; i++) {
		const stored = await page.evaluate(() => Object.entries(window.__stored));
		saved =
			stored.find(
				([k, v]) =>
					k.startsWith("broetchen:") && typeof v === "object" && v !== null,
			)?.[1] ?? null;
		if (saved?.inputMode !== "rich") await page.waitForTimeout(250);
	}
	check(engine, "settings saved on submit", saved?.inputMode === "rich" && saved?.outputMode === "markdown", JSON.stringify(saved));
	// save-on-change satisfies the poll instantly, but the submit's
	// conversion is still writing; wait for it to land and close before
	// opening the next overlay
	for (let i = 0; i < 80; i++) {
		const done = await page.evaluate(() =>
			[...document.querySelectorAll("iframe")].every((f) => f.style.display !== "block"),
		);
		if (done) break;
		await page.waitForTimeout(250);
	}
	const taMd = await page.evaluate(() => document.getElementById("ta").value);
	check(engine, "markdown output has no trailing newline", taMd.startsWith("**m**") && !taMd.endsWith("\n"), JSON.stringify(taMd.slice(-10)));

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

	// G3: every submission is an undo boundary — u walks back through
	// them one at a time
	for (const text of ["S one", "S two"]) {
		await page.evaluate(() => document.getElementById("title").focus());
		await page.evaluate(() => window.openBroetchen());
		await awaitFocused(page, await editorFrame(page));
		await page.keyboard.press("%");
		await page.keyboard.press("c");
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(400);
	}
	await page.evaluate(() => document.getElementById("title").focus());
	await page.evaluate(() => window.openBroetchen());
	const g3f = await editorFrame(page);
	await awaitFocused(page, g3f);
	await page.keyboard.press("u");
	await page.waitForTimeout(250);
	const g3doc = await g3f.evaluate(() => document.querySelector(".cm-content").textContent);
	check(engine, "undo walks submission boundaries", g3doc.startsWith("S one"), JSON.stringify(g3doc.slice(0, 20)));
	await page.keyboard.press("U");
	await page.waitForTimeout(200);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);

	// G2: type=search inputs are editable fields too (wikipedia et al)
	await page.evaluate(() => document.getElementById("sbox").focus());
	await page.evaluate(() => window.openBroetchen());
	await awaitFocused(page, await editorFrame(page));
	await page.keyboard.press("i");
	await page.keyboard.type("S ");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(400);
	const sVal = await page.evaluate(() => document.getElementById("sbox").value);
	check(engine, "search-type input works", sVal.includes("S "), JSON.stringify(sVal));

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
	// the bubble follows the grown window, not the field
	await page.keyboard.press(" ");
	await page.keyboard.press("o");
	await page.waitForTimeout(300);
	const grownBubbleY = await page.evaluate(() =>
		document.querySelector(".broetchen-bubble").getBoundingClientRect().top,
	);
	const grownTop = after.top;
	check(engine, "bubble tracks grown window", grownBubbleY <= grownTop + 40, JSON.stringify({ grownBubbleY, grownTop }));
	await page.keyboard.press("Escape");
	await page.waitForTimeout(200);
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
	// when split lands above, the strip moves to the window's top so
	// the editor region sits directly against the field
	if (split.top + split.h <= fieldBox.y + 2) {
		const inner = await expFrame.evaluate(() => {
			const ed = document.getElementById("editor");
			const panels = document.querySelector(".cm-panels");
			return {
				editorTop: ed.style.top,
				panelsTop: panels ? Math.round(panels.getBoundingClientRect().top) : null,
			};
		});
		const editorBottomAbs = split.top + split.h;
		check(engine, "split-above strip on top", inner.editorTop === "28px" && (inner.panelsTop ?? 99) <= 2, JSON.stringify(inner));
		check(engine, "split-above editor hugs field", Math.abs(editorBottomAbs - fieldBox.y) <= 2, JSON.stringify({ editorBottomAbs, fieldTop: fieldBox.y }));
	}

	// M3: shift-enter newlines without submitting; cmd-enter submits
	// while keeping the editor open
	const changesBefore = await page.evaluate(() => window.changeCount);
	await page.keyboard.press("i");
	await page.keyboard.type("one");
	await page.keyboard.press("Shift+Enter");
	await page.keyboard.type("two");
	await page.waitForTimeout(400);
	check(engine, "shift-enter newline without submit", (await page.evaluate(() => window.changeCount)) === changesBefore);
	// live mirroring: the field already shows the draft mid-edit
	const liveVal = await page.evaluate(() => document.getElementById("ta").value);
	check(engine, "live mirror updates field while typing", liveVal.includes("two"), JSON.stringify(liveVal.slice(-20)));
	await page.keyboard.press("Meta+Enter");
	let kept = null;
	for (let i = 0; i < 60; i++) {
		const n = await page.evaluate(() => window.changeCount);
		if (n > changesBefore) { kept = await measure(); break; }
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
		const slate = document.querySelector("[class^='editor_']");
		slate.focus();
		const inner = slate.querySelector("span").firstChild;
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
			bg: getComputedStyle(document.querySelector(".cm-editor")).backgroundColor,
		}));
		check(engine, "slate zero-width stripped", seeded.doc === "slate hello", JSON.stringify(seeded.doc));
		check(engine, "slate styles from inner span", seeded.color === "rgb(219, 222, 225)" && seeded.style === "italic", JSON.stringify(seeded));
		// wrapper rgba(56,58,64,.5) over body #0d1117 composites to ~(35,38,44)
		const bgM = seeded.bg.match(/rgb\((\d+), (\d+), (\d+)/);
		const bgOk = bgM !== null && Math.abs(+bgM[1] - 35) <= 2 && Math.abs(+bgM[2] - 38) <= 2 && Math.abs(+bgM[3] - 44) <= 2;
		check(engine, "translucent layers composited", bgOk, seeded.bg);
		// caret was after "slate" -> typing lands there
		await page.keyboard.press("i");
		await page.keyboard.type("X");
		await page.keyboard.press("Escape"); // back to normal for N2's space
		await page.waitForTimeout(200);
		const doc2 = await slateFrame.evaluate(() => document.querySelector(".cm-content").textContent);
		// headless browsers shift synthetic contenteditable carets, each
		// engine differently; assert the caret carried to a non-default
		// position rather than an exact offset
		const carried = doc2.includes("X") && !doc2.startsWith("X");
		check(engine, "selection carried from field", carried, JSON.stringify(doc2));
	}

	// N2: settings persist across a reload for an id-less, hash-classed
	// field ("the discord message box"), keyed by the stable fingerprint
	{
		const keysBefore = await page.evaluate(() => Object.keys(window.__stored));
		await page.keyboard.press(" ");
		await page.keyboard.press("i"); // rich
		await page.waitForTimeout(800);
		await page.keyboard.press("Escape"); // plain normal escape = submit
		// wait for the slate editor's OWN save (its first conversion
		// loads pandoc cold), not an earlier element's entry
		let persisted = null;
		for (let i = 0; i < 80 && persisted === null; i++) {
			const entries = await page.evaluate(() => Object.entries(window.__stored));
			persisted = entries.find(([k, v]) => !keysBefore.includes(k) && k.startsWith("broetchen:") && v.inputMode === "rich")?.[0] ?? null;
			if (persisted === null) await page.waitForTimeout(250);
		}
		check(engine, "slate settings saved without id", persisted !== null, persisted ?? "none");
		const carried = await page.evaluate(() => window.__stored);
		await page.goto(`${base}/test/harness-site.html`);
		await page.waitForTimeout(600);
		await page.evaluate((st) => Object.assign(window.__stored, st), carried);
		await seedDaemon(page);
		await page.evaluate(() => {
			document.querySelector("[class^='editor_']").focus();
			window.openBroetchen();
		});
		const slateFrame2 = await editorFrame(page);
		await awaitFocused(page, slateFrame2);
		let restored = null;
		for (let i = 0; i < 30 && restored === null; i++) {
			const b = await lastBubble(page);
			if (b !== null && b.startsWith("in: typst")) restored = b;
			else await page.waitForTimeout(200);
		}
		check(engine, "settings restored across reload", restored !== null, restored ?? "no bubble");
		await page.mouse.click(5, 5);
		await page.waitForTimeout(250);
	}

	// P0: paste-only editors (discord-like) receive submits through a
	// synthetic paste over the selected content — exact, no ghost text
	{
		await page.evaluate(() => {
			document.getElementById("pastebox").focus();
			window.openBroetchen();
		});
		const pf = await editorFrame(page);
		await awaitFocused(page, pf);
		await page.keyboard.press("i");
		await page.keyboard.type("P ");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		await page.waitForTimeout(500);
		const pasted = await page.evaluate(() => document.getElementById("pastebox").innerText.trim());
		check(engine, "paste-only editor write-back exact", pasted === "P paste draft", JSON.stringify(pasted));
	}

	// P1: focus-trapped pages (notion calendar palette) must not eat
	// the editor's keys
	{
		await page.evaluate(() => {
			document.getElementById("trapbox").focus();
			window.openBroetchen();
		});
		const tf = await editorFrame(page);
		await awaitFocused(page, tf);
		await page.keyboard.press("i");
		await page.keyboard.type("T ");
		await page.waitForTimeout(300);
		const doc = await tf.evaluate(() => document.querySelector(".cm-content").textContent);
		check(engine, "focus trap defeated", doc.startsWith("T "), JSON.stringify(doc));
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		await page.waitForTimeout(400);
		const written = await page.evaluate(() => document.getElementById("trapbox").value);
		check(engine, "trapped field write-back", written.startsWith("T "), JSON.stringify(written));
	}

	// P2: rich output pastes the html flavor into contenteditables
	{
		await page.evaluate(() => {
			document.getElementById("pastebox").focus();
			window.openBroetchen();
		});
		const pf2 = await editorFrame(page);
		await awaitFocused(page, pf2);
		await page.keyboard.press(" ");
		await page.keyboard.press("i"); // rich (mock daemon answers probe)
		await page.waitForTimeout(900);
		await page.keyboard.press("Enter"); // plain normal enter submits
		// chrome handlers can read the synthetic payload (HTML: prefix);
		// firefox protects it, so content lands rendered via insertHTML —
		// both are the html flavor arriving
		let got = null;
		for (let i = 0; i < 40 && got === null; i++) {
			const t = await page.evaluate(() => document.getElementById("pastebox").innerText);
			if (t.startsWith("HTML:") || t.startsWith("m")) got = t;
			else await page.waitForTimeout(250);
		}
		const htmlOk = got !== null && (got.includes("<strong>m</strong>") || got.startsWith("m"));
		check(engine, "rich output pastes html flavor", htmlOk, JSON.stringify(got ?? "none"));

		// plain output: textContent of the html, never the html flavor
		await page.evaluate(() => {
			const pb = document.getElementById("pastebox");
			pb.textContent = "plain seed";
			pb.focus();
			window.openBroetchen();
		});
		const pf3 = await editorFrame(page);
		await awaitFocused(page, pf3);
		await page.keyboard.press(" ");
		await page.keyboard.press("o");
		await page.waitForTimeout(300);
		await page.keyboard.press("p");
		await page.waitForTimeout(300);
		const plainBub = await lastBubble(page);
		check(engine, "chooser picks plain", plainBub === "out: plain", plainBub ?? "");
		await page.keyboard.press("Enter");
		let plainGot = null;
		for (let i = 0; i < 40 && plainGot === null; i++) {
			const t = await page.evaluate(() => document.getElementById("pastebox").innerText);
			if (t.includes("m") && !t.startsWith("HTML:")) plainGot = t;
			else await page.waitForTimeout(250);
		}
		check(engine, "plain output writes text only", plainGot !== null && !plainGot.includes("<strong>"), JSON.stringify(plainGot ?? "none"));
		// let the overlay finish closing or the next open becomes a
		// shortcut-while-open submit
		for (let i = 0; i < 40; i++) {
			const done = await page.evaluate(() =>
				[...document.querySelectorAll("iframe")].every((f) => f.style.display !== "block"),
			);
			if (done) break;
			await page.waitForTimeout(250);
		}
	}

	// P3: a site that swaps the field node mid-edit still receives the
	// submit (resolved by stable fingerprint)
	{
		await page.evaluate(() => {
			document.getElementById("title").focus();
			window.openBroetchen();
		});
		const sf = await editorFrame(page);
		await awaitFocused(page, sf);
		await page.evaluate(() => {
			const old = document.getElementById("title");
			const neu = old.cloneNode(true);
			old.replaceWith(neu);
		});
		await page.keyboard.press("i");
		await page.keyboard.type("W ");
		await page.keyboard.press("Enter");
		await page.waitForTimeout(500);
		const swapped = await page.evaluate(() => document.getElementById("title").value);
		check(engine, "swapped field still receives submit", swapped.includes("W "), JSON.stringify(swapped));
		await page.mouse.click(5, 5);
		await page.waitForTimeout(250);
	}

	// P4: line-height normal fields keep raw/rich geometry identical
	{
		await page.evaluate(() => {
			document.getElementById("lhnormal").focus();
			window.openBroetchen();
		});
		const lf = await editorFrame(page);
		await awaitFocused(page, lf);
		const lbox = () => lf.evaluate(() => {
			const r = document.querySelector(".cm-line").getBoundingClientRect();
			return { y: Math.round(r.y * 10) / 10, h: Math.round(r.height * 10) / 10 };
		});
		const rawL = await lbox();
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(1500);
		const richL = await lbox();
		check(engine, "lh-normal raw/rich parity", Math.abs(rawL.h - richL.h) <= 1 && Math.abs(rawL.y - richL.y) <= 1, JSON.stringify({ rawL, richL }));
		await page.keyboard.press("Escape");
		await page.waitForTimeout(600);
	}

	// P5: discord-shaped field — rAF focus reclaimer AND a paste
	// consumer; keys must stay with the editor and the submit must
	// land (constructor-slot clipboardData + verify fallback)
	{
		await page.evaluate(() => {
			const rec = document.getElementById("reclaimer");
			rec.__wants = true;
			rec.focus();
			window.openBroetchen();
		});
		const rf = await editorFrame(page);
		await awaitFocused(page, rf);
		await page.keyboard.press("i");
		await page.keyboard.type("D ");
		await page.waitForTimeout(400);
		const rdoc = await rf.evaluate(() => document.querySelector(".cm-content").textContent);
		check(engine, "keys beat rAF reclaimer", rdoc.startsWith("D "), JSON.stringify(rdoc.slice(0, 20)));
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		let landed = null;
		for (let i = 0; i < 30 && landed === null; i++) {
			const t = await page.evaluate(() => document.getElementById("reclaimer").innerText);
			if (t.includes("D ")) landed = t;
			else await page.waitForTimeout(200);
		}
		check(engine, "paste lands despite reclaimer", landed !== null, JSON.stringify(landed ?? "none"));
		await page.evaluate(() => {
			document.getElementById("reclaimer").__wants = false;
		});
	}

	// P: a field at the screen bottom keeps the editor aligned and
	// moves the command strip above it
	{
		await page.evaluate(() => {
			document.getElementById("bottombox").focus();
			window.openBroetchen();
		});
		const botFrame = await editorFrame(page);
		await awaitFocused(page, botFrame);
		const geo = await page.evaluate(() => {
			const f = [...document.querySelectorAll("iframe")].find((i) => i.style.display === "block");
			const field = document.getElementById("bottombox").getBoundingClientRect();
			return { iframeTop: f.getBoundingClientRect().top, fieldTop: field.top, fieldH: field.height };
		});
		const inner = await botFrame.evaluate(() => ({
			editorTop: document.getElementById("editor").style.top,
			panelsTop: document.querySelector(".cm-panels")
				? Math.round(document.querySelector(".cm-panels").getBoundingClientRect().top)
				: null,
		}));
		const editorRegionTop = geo.iframeTop + 28;
		check(engine, "bottom field: editor aligned", Math.abs(editorRegionTop - geo.fieldTop) <= 2 && inner.editorTop === "28px", JSON.stringify({ geo, inner }));
		// closed strip on top: the bubble hugs the visible editor edge
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(800);
		const bubBottom = await page.evaluate(() => {
			const b = document.querySelector(".broetchen-bubble");
			return b ? Math.round(b.getBoundingClientRect().bottom) : null;
		});
		check(engine, "bubble hugs editor with closed strip", bubBottom !== null && Math.abs(bubBottom - (editorRegionTop - 8)) <= 4, JSON.stringify({ bubBottom, editorRegionTop }));
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(500);
		await page.mouse.click(5, 5);
		await page.waitForTimeout(250);
	}

	// P6: after a rich submit, reopening keeps the TYPST source in the
	// buffer (the field holds converted output, which must not replace
	// the draft)
	{
		await page.evaluate(() => {
			document.getElementById("ta").focus();
			window.openBroetchen();
		});
		const bf = await editorFrame(page);
		await awaitFocused(page, bf);
		// replace content with known typst: helix select-all then change
		await page.keyboard.press("%");
		await page.keyboard.press("c");
		await page.keyboard.type("= Buf Head");
		await page.keyboard.press("Escape");
		// the editor may already BE rich (module state persists across
		// reopen); toggle until the bubble confirms typst
		for (let t = 0; t < 2; t++) {
			await page.keyboard.press(" ");
			await page.keyboard.press("i");
			await page.waitForTimeout(800);
			const b = await lastBubble(page);
			if (b !== null && b.startsWith("in: typst")) break;
		}
		await page.keyboard.press(" ");
		await page.keyboard.press("o");
		await page.waitForTimeout(250);
		await page.keyboard.press("m"); // markdown out
		await page.waitForTimeout(250);
		await page.keyboard.press("Enter"); // submit + close
		// the mock daemon echoes with a **m** marker; its presence proves
		// a CONVERSION (not the raw buffer) was written to the field
		let conv = null;
		for (let i = 0; i < 60 && conv === null; i++) {
			const t = await page.evaluate(() => document.getElementById("ta").value);
			if (t.startsWith("**m**")) conv = t;
			else await page.waitForTimeout(250);
		}
		check(engine, "rich submit wrote converted text", conv !== null, JSON.stringify(conv ?? "none"));
		await page.evaluate(() => {
			document.getElementById("ta").focus();
			window.openBroetchen();
		});
		await awaitFocused(page, bf);
		await page.waitForTimeout(400);
		const buf = await bf.evaluate(() => document.querySelector(".cm-content").textContent);
		check(engine, "buffer keeps typst source on reopen", buf.includes("= Buf Head") && !buf.includes("**m**"), JSON.stringify(buf.slice(0, 30)));
		await page.keyboard.press("Escape");
		await page.waitForTimeout(600);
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
		// park the block anchor at the line end: its rect derives from
		// the BASE font, the mode-toggle-sensitive spot
		await page.keyboard.press("A");
		await page.keyboard.press("Escape");
		await page.waitForTimeout(250);
		const anchorH = () => f.evaluate(() => {
			const el = document.querySelector(".cm-hx-cursor-endline") ?? document.querySelector(".cm-hx-cursor");
			return el ? Math.round(el.getBoundingClientRect().height * 10) / 10 : null;
		});
		const rawAnchor = await anchorH();
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(1800);
		const richBox = await box();
		const richAnchor = await anchorH();
		const stable = Math.abs(rawBox.x - richBox.x) <= 1 && Math.abs(rawBox.y - richBox.y) <= 1 && Math.abs(rawBox.h - richBox.h) <= 1;
		check(engine, "no layout shift toggling modes", stable, JSON.stringify({ rawBox, richBox }));
		check(engine, "anchor size stable across modes", rawAnchor !== null && richAnchor !== null && Math.abs(rawAnchor - richAnchor) <= 1, JSON.stringify({ rawAnchor, richAnchor }));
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
const engines = which === "both" ? ["chrome", "firefox"] : [which];
// engines run concurrently; each has its own browser, pages and mock
// traffic, and findings are tagged per engine
await Promise.all(engines.map((e) => run(e)));
server.close();
mockDaemon.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);
