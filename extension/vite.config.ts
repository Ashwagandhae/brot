import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const dedupe = [
	"@codemirror/state",
	"@codemirror/view",
	"@codemirror/language",
	"@codemirror/commands",
	"@codemirror/search",
	"@codemirror/lint",
	"@codemirror/autocomplete",
	"@lezer/common",
	"@lezer/highlight",
	"codemirror",
	"codemirror-lang-typst",
];

export default defineConfig({
	plugins: [wasm()],
	resolve: {
		dedupe,
		alias: [
			{
				find: "@codemirror-lang-typst/wasm/typst_syntax.js",
				replacement: here(
					"../node_modules/codemirror-lang-typst/wasm/typst_syntax.js",
				),
			},
			// pandoc-wasm's exports map doesn't expose its src/ subpaths
			{
				find: /^pandoc-wasm\/src\/(.*)/,
				replacement: `${here("../node_modules/pandoc-wasm/src")}/$1`,
			},
		],
	},
	build: {
		target: "esnext",
		outDir: "dist",
		rollupOptions: {
			input: [here("editor.html"), here("options.html")],
		},
	},
});
