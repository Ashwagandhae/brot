declare module "pandoc-wasm/src/core.js" {
	export function createPandocInstance(wasmBinary: ArrayBuffer): Promise<{
		convert: (
			options: Record<string, unknown>,
			stdin: string | null,
			files?: Record<string, string | Blob>,
		) => Promise<{ stdout: string; stderr: string }>;
	}>;
}

declare module "pandoc-wasm/src/pandoc.wasm?url" {
	const url: string;
	export default url;
}
