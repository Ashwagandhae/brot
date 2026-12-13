import { copyFileSync, renameSync, existsSync } from "node:fs";

copyFileSync("manifest.json", "dist/manifest.json");
// vite's html build nests the page under the project folder name
for (const nested of ["dist/editor.html"]) {
	if (!existsSync(nested) && existsSync("dist/extension/editor.html")) {
		renameSync("dist/extension/editor.html", nested);
	}
}
console.log("manifest copied");
