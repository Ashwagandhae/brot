import { getContext, setContext } from "svelte";
import type { WithProps } from "./componentProps";

export type OpenComponentPalette = (
  withProps: WithProps<{
    onfinish: () => void;
  }>
) => void;

export function setComponentPaletteContext(
  context: () => OpenComponentPalette
) {
  setContext("snippetPaletteContext", context);
}

export function getComponentPaletteContext(): () => OpenComponentPalette {
  return getContext("snippetPaletteContext");
}
