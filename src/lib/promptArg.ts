import type { ArgType } from "./actions";
import type { ArgTypesMap } from "./arg";
import ArgPrompt from "./ArgPrompt.svelte";
import type { OpenComponentPalette } from "./componentPalette";
import { withProps } from "./componentProps";

/// asks the user for one argument, resolving null when dismissed;
/// paletteProps overlay the arg palette's own props for this call
export type PromptArg = <K extends ArgType>(
	argType: K,
	paletteProps?: Record<string, unknown>,
) => Promise<ArgTypesMap[K] | null>;

export function makeArgPrompt(open: OpenComponentPalette): PromptArg {
	return <K extends ArgType>(
		argType: K,
		paletteProps?: Record<string, unknown>,
	) =>
		new Promise<ArgTypesMap[K] | null>((resolve) => {
			open(
				withProps(ArgPrompt, {
					argType,
					paletteProps,
					onvalue: (value: ArgTypesMap[ArgType] | null) =>
						// the palette for argType yields ArgTypesMap[K]; the
						// ArgPaletteMap index can't carry that correlation
						resolve(value as ArgTypesMap[K] | null),
				}),
			);
		});
}
