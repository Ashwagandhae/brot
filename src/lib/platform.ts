import { invoke } from "@tauri-apps/api/core";
import { writable, type Writable } from "svelte/store";
import type { Locater } from "../../src-tauri/bindings/Locater";
import { locaterToUrl } from "./locater";

export type Platform = "tab" | "window" | "android";

let cached: Platform | null = null;

export function getPlatformName(): Platform {
  if (cached == null) {
    // only the Android System WebView carries "Android" in its UA
    cached = !isTauri()
      ? "tab"
      : navigator.userAgent.includes("Android")
        ? "android"
        : "window";
  }
  return cached;
}

export function isTauri(): boolean {
  return !!(window as unknown as any).__TAURI_INTERNALS__;
}

export let platform: Writable<Platform> = writable(getPlatformName());

export async function openExternal(
  locater: Locater,
  selection?: string | null,
  query?: string | null,
) {
  if (getPlatformName() == "tab") {
    const url = locaterToUrl(locater);
    const params = [
      ...(selection == null ? [] : [`sel=${selection}`]),
      ...(query == null ? [] : [query]),
    ];
    const full =
      params.length === 0
        ? url
        : url + (url.includes("?") ? "&" : "?") + params.join("&");
    window.open(full, "_blank");
  } else {
    invoke("open_window", { locater, selection, query });
  }
}

export async function updateWindowState(locater: Locater) {
  if (getPlatformName() == "tab") return;
  invoke("update_window_state", { locater });
}

export async function sendCompleteSearch(accepted: boolean) {
  if (getPlatformName() == "tab") return;
  await invoke("complete_search", { accepted });
}
