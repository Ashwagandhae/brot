// window-mode geometry matrix: a field at many screen positions, in
// overlay / grown / split modes, asserting the layout axioms:
//   - overlay: editor region aligned to the field, fully on screen,
//     strip on the far side only when the near side lacks room
//   - grown (space w w): >= requested size, on screen
//   - split (space w v): field-sized, beside the field per the side
//     priority, on screen, never overlapping the field
//   - bubble: always fully on screen; above the window's top-right
//     whenever there is room
// usage: node test/geometry.mjs [chrome|firefox|both]
import { chromium, firefox } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = join(here, "..", "dist");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".woff2": "font/woff2", ".css": "text/css" };
const server = createServer(async (req, res) => {
	const path = req.url.split("?")[0];
	try {
		const b = await readFile(path === "/geo.html" ? join(here, "harness-geometry.html") : join(dist, path.slice(1)));
		res.setHeader("Content-Type", (path === "/geo.html" ? MIME[".html"] : MIME[extname(path)]) ?? "application/octet-stream");
		res.end(b);
	} catch { res.statusCode = 404; res.end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const VW = 1100;
const VH = 750;
const STRIP = 28;
const POSITIONS = [
	{ name: "top-left", x: 8, y: 8 },
	{ name: "top-right", x: VW - 328, y: 8 },
	{ name: "center", x: VW / 2 - 160, y: VH / 2 - 60 },
	{ name: "bottom-left", x: 8, y: VH - 120 },
	{ name: "bottom-right", x: VW - 328, y: VH - 120 },
	{ name: "bottom-center", x: VW / 2 - 160, y: VH - 110 },
	{ name: "left-edge", x: 0, y: VH / 2 - 60 },
	{ name: "right-edge", x: VW - 322, y: VH / 2 - 60 },
];

const results = [];
function check(engine, pos, name, pass, detail = "") {
	results.push(pass);
	if (!pass) console.log(`BAD [${engine}/${pos}] ${name} — ${detail}`);
}

async function run(engine) {
	const browser = engine === "chrome"
		? await chromium.launch({ channel: "chrome", headless: true })
		: await firefox.launch({ headless: true });
	const page = await browser.newPage({ viewport: { width: VW, height: VH } });
	await page.goto(`${base}/geo.html`);
	await page.waitForTimeout(500);
	for (const pos of POSITIONS) {
		await page.evaluate(({ x, y }) => window.placeField(x, y), pos);
		await page.evaluate(() => { document.getElementById("field").focus(); window.openBroetchen(); });
		// wait for visible + focused editor
		let frame = null;
		for (let i = 0; i < 60 && frame === null; i++) {
			for (const h of await page.$$("iframe")) {
				if (!(await h.evaluate((el) => el.style.display === "block"))) continue;
				const f = await h.contentFrame();
				if (f && (await f.evaluate(() => document.querySelector(".cm-editor")?.classList.contains("cm-focused")).catch(() => false))) frame = f;
			}
			if (frame === null) await page.waitForTimeout(150);
		}
		if (frame === null) { check(engine, pos.name, "editor opens focused", false, "timeout"); continue; }
		const geo = () => page.evaluate(() => {
			const f = [...document.querySelectorAll("iframe")].find((i) => i.style.display === "block").getBoundingClientRect();
			const field = document.getElementById("field").getBoundingClientRect();
			const b = document.querySelector(".broetchen-bubble")?.getBoundingClientRect() ?? null;
			return {
				fr: { x: f.x, y: f.y, w: f.width, h: f.height, r: f.right, b: f.bottom },
				field: { x: field.x, y: field.y, w: field.width, h: field.height, r: field.right, b: field.bottom },
				bub: b === null ? null : { x: b.x, y: b.y, r: b.right, b: b.bottom },
			};
		});
		const innerEdge = () => frame.evaluate(() => document.getElementById("editor").style.top);
		// --- overlay mode ---
		let g = await geo();
		let edge = await innerEdge(); // "28px" => strip on top
		const edTop = edge === "28px" ? g.fr.y + STRIP : g.fr.y;
		check(engine, pos.name, "overlay editor aligned", Math.abs(edTop - g.field.y) <= 2 && Math.abs(g.fr.x - g.field.x) <= 2, JSON.stringify({ edTop, g, edge }));
		check(engine, pos.name, "overlay on screen", g.fr.y >= -1 && g.fr.b <= VH + 1 && g.fr.x >= -1 && g.fr.r <= VW + 1, JSON.stringify(g.fr));
		// strip side correctness: below unless no room below
		const roomBelow = VH - (edTop + g.field.h) >= STRIP;
		check(engine, pos.name, "strip side", roomBelow ? edge === "0" || edge === "0px" || edge === "" : edge === "28px", JSON.stringify({ edge, roomBelow }));
		// bubble axiom (space i generates one)
		await page.keyboard.press(" ");
		await page.keyboard.press("i");
		await page.waitForTimeout(700);
		g = await geo();
		if (g.bub !== null) {
			const onScreen = g.bub.x >= 0 && g.bub.y >= 0 && g.bub.r <= VW && g.bub.b <= VH;
			check(engine, pos.name, "bubble on screen", onScreen, JSON.stringify(g.bub));
			const roomAbove = g.fr.y >= 40;
			if (roomAbove) {
				// with the strip on top and the command line closed the bubble
				// may hug the visible editor edge: one strip (28px) into the
				// window, never below it
				check(engine, pos.name, "bubble above top-right", g.bub.b <= g.fr.y + 28 + 2 && Math.abs(g.bub.r - Math.min(g.fr.r, VW - 4)) <= 16, JSON.stringify({ bub: g.bub, fr: g.fr }));
			}
		} else {
			check(engine, pos.name, "bubble exists", false, "none");
		}
		await page.keyboard.press(" ");
		await page.keyboard.press("i"); // back to raw
		await page.waitForTimeout(500);
		// --- grown mode ---
		await page.keyboard.press(" ");
		await page.keyboard.press("w");
		await page.waitForTimeout(250);
		await page.keyboard.press("w");
		await page.waitForTimeout(400);
		g = await geo();
		check(engine, pos.name, "grown on screen", g.fr.y >= -1 && g.fr.b <= VH + 1 && g.fr.x >= -1 && g.fr.r <= VW + 1, JSON.stringify(g.fr));
		check(engine, pos.name, "grown big enough", g.fr.h >= 380 && g.fr.w >= g.field.w - 2, JSON.stringify(g.fr));
		// toggle back
		await page.keyboard.press(" ");
		await page.keyboard.press("w");
		await page.waitForTimeout(250);
		await page.keyboard.press("w");
		await page.waitForTimeout(300);
		// --- split mode ---
		await page.keyboard.press(" ");
		await page.keyboard.press("w");
		await page.waitForTimeout(250);
		await page.keyboard.press("v");
		await page.waitForTimeout(400);
		g = await geo();
		const overlap = !(g.fr.b <= g.field.y + 2 || g.fr.y >= g.field.b - 2 || g.fr.r <= g.field.x + 2 || g.fr.x >= g.field.r - 2);
		check(engine, pos.name, "split beside field", !overlap, JSON.stringify({ fr: g.fr, field: g.field }));
		check(engine, pos.name, "split on screen", g.fr.y >= -1 && g.fr.b <= VH + 1 && g.fr.x >= -1 && g.fr.r <= VW + 1, JSON.stringify(g.fr));
		check(engine, pos.name, "split field-sized", Math.abs(g.fr.w - g.field.w) <= 2 && Math.abs(g.fr.h - (g.field.h + STRIP)) <= 2, JSON.stringify(g));
		// close via shortcut-submit
		await page.evaluate(() => window.openBroetchen());
		await page.waitForTimeout(600);
	}
	await browser.close();
}

const which = process.argv[2] ?? "both";
const engines = which === "both" ? ["chrome", "firefox"] : [which];
await Promise.all(engines.map(run));
server.close();
const passed = results.filter(Boolean).length;
console.log(`geometry: ${passed}/${results.length} ok`);
process.exit(passed === results.length ? 0 : 1);
