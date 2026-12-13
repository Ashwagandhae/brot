// drive the real content script against REAL framework editors (slate =
// discord, lexical = google messages, prosemirror, ckeditor = teams
// class). Needs network for the CDN bundles; run via npm run
// test:frameworks. Asserts the four axioms per fixture: content lands,
// field stays editable, reopen keeps the buffer, and the page throws NO
// errors (a slate "cannot resolve point" means we bricked the composer).
import { chromium, firefox } from "playwright";
import { createServer } from "node:http";
import { readFile, cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = await mkdtemp(join(tmpdir(), "bx-fw-"));
await cp(join(here, "..", "dist"), dist, { recursive: true });
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".woff2": "font/woff2", ".css": "text/css" };
const server = createServer(async (req, res) => {
	const path = req.url.split("?")[0];
	const file = path.startsWith("/fw/") ? join(here, "fw", path.slice(4)) : join(dist, path.slice(1));
	try {
		const b = await readFile(file);
		res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
		res.end(b);
	} catch {
		res.statusCode = 404;
		res.end();
	}
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const contentJs = await readFile(join(dist, "content.js"), "utf8");

let passed = 0;
let failed = 0;
function check(label, ok, detail = "") {
	if (ok) passed += 1;
	else {
		failed += 1;
		console.log(`FAIL ${label} ${detail}`);
	}
}

async function editorFrame(page) {
	for (let i = 0; i < 50; i++) {
		for (const h of await page.$$("iframe")) {
			if (!(await h.evaluate((el) => el.style.display === "block").catch(() => false))) continue;
			const f = await h.contentFrame();
			if (f && (await f.evaluate(() => document.querySelector(".cm-editor")?.classList.contains("cm-focused")).catch(() => false))) return f;
		}
		await page.waitForTimeout(200);
	}
	return null;
}

async function drive(pw, engine, opts, fixture, seedText, rich) {
	const tag = `[${engine}/${fixture}${rich ? "/rich" : ""}]`;
	const browser = await pw.launch(opts);
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(`${base}/fw/${fixture}.html`);
	let ready = false;
	for (let i = 0; i < 120 && !ready; i++) {
		ready = await page.evaluate(() => window.__fwReady === true).catch(() => false);
		if (!ready) await page.waitForTimeout(250);
	}
	check(`${tag} fixture ready`, ready, await page.evaluate(() => window.__fwError ?? "timeout").catch(() => "gone"));
	if (!ready) return browser.close();
	await page.evaluate((b) => { window.EDITOR_BASE = b; }, base);
	await page.evaluate(() => {
		window.__stages = [];
		document.addEventListener("broetchen-stage", (e) => window.__stages.push(e.detail), true);
	});
	await page.evaluate(contentJs);
	await page.evaluate(() => {
		const ce = document.querySelector("[contenteditable=true], [contenteditable=''], .ck-editor__editable");
		ce.focus();
		window.__zooEl = ce;
		window.openBroetchen();
	});
	const fr = await editorFrame(page);
	check(`${tag} editor focused`, fr !== null);
	if (fr === null) return browser.close();
	const doc0 = await fr.evaluate(() => document.querySelector(".cm-content").textContent);
	check(`${tag} seed read`, doc0.includes(seedText), JSON.stringify(doc0));
	if (rich) {
		await page.keyboard.press(" ");
		await page.keyboard.press("i"); // typst input
		await page.waitForTimeout(600);
		await page.keyboard.press(" ");
		await page.keyboard.press("o");
		await page.waitForTimeout(400);
		await page.keyboard.press(" "); // rich output
		await page.waitForTimeout(400);
		await page.keyboard.press("i");
		await page.keyboard.type("RICH *night* ");
	} else {
		await page.keyboard.press("i");
		await page.keyboard.type("NIGHT ");
	}
	await page.keyboard.press("Escape");
	await page.keyboard.press("Enter");
	// ckeditor needs beforeinput with target ranges; in the page-world
	// harness execCommand fires none, but real firefox extensions DO get
	// one for content-script execCommand (bugzilla 1618091) — so on
	// ff/ckeditor only prove we didn't crash or corrupt the composer
	const ckHarnessGap = engine === "ff" && fixture === "ckeditor";
	let landedText = null;
	for (let i = 0; i < (ckHarnessGap ? 12 : 60) && landedText === null; i++) {
		const t = await page.evaluate(() => window.__zooEl.innerText);
		if (t.includes(rich ? "RICH" : "NIGHT")) landedText = t;
		else await page.waitForTimeout(250);
	}
	if (!ckHarnessGap) check(`${tag} submit landed`, landedText !== null, JSON.stringify(await page.evaluate(() => window.__zooEl.innerText).catch(() => "?")));
	if (rich && landedText !== null) {
		const html = await page.evaluate(() => window.__zooEl.innerHTML);
		check(`${tag} rich formatting`, html.includes("<strong>") || html.includes("<em>") || html.includes("<i>"), html.slice(0, 120));
	}
	// no duplication: the submit REPLACED the old content
	if (landedText !== null) check(`${tag} replaced not appended`, !landedText.includes(seedText + seedText.split(" ")[0]), JSON.stringify(landedText.slice(0, 60)));
	// still editable through the framework itself
	await page.evaluate(() => window.__zooEl.focus());
	await page.keyboard.press("End");
	await page.keyboard.type("Z");
	await page.waitForTimeout(500);
	const after = await page.evaluate(() => window.__zooEl.innerText);
	check(`${tag} editable after`, after.includes("Z"), JSON.stringify(after.slice(0, 60)));
	// model/dom agreement for slate: ghost text would diverge here
	if (fixture === "slate") {
		const agree = await page.evaluate(() => {
			const dom = window.__zooEl.innerText.replace(/\s+/g, " ").trim();
			const model = window.__slateEditor.children
				.map((n) => n.children.map((c) => c.text ?? "").join(""))
				.join(" ")
				.replace(/\s+/g, " ")
				.trim();
			return JSON.stringify({ dom, model, agree: dom === model });
		});
		check(`${tag} model matches dom (no ghost)`, JSON.parse(agree).agree, agree);
	}
	// the page must not have thrown: framework errors mean a bricked composer
	const stages = await page.evaluate(() => window.__stages);
	check(`${tag} no page errors`, errors.length === 0, `stages=${JSON.stringify(stages)} ${errors.slice(0, 2).join(" | ").slice(0, 140)}`);
	if (failed > 0) console.log(`     ${tag} stages: ${JSON.stringify(stages)}`);
	await browser.close();
}

const engines = [];
const which = process.argv[2] ?? "both";
if (which !== "chrome") engines.push([firefox, "ff", { headless: true }]);
if (which !== "firefox") engines.push([chromium, "cr", { channel: "chrome", headless: true }]);
await Promise.all(
	engines.map(async ([pw, name, opts]) => {
		await drive(pw, name, opts, "slate", "discord draft", false);
		await drive(pw, name, opts, "lexical", "messages draft", false);
		await drive(pw, name, opts, "prosemirror", "teams draft", false);
		await drive(pw, name, opts, "ckeditor", "ck draft", false);
		await drive(pw, name, opts, "ckeditor", "ck draft", true);
	}),
);
server.close();
console.log(`${passed}/${passed + failed} passed`);
process.exit(failed === 0 ? 0 : 1);
