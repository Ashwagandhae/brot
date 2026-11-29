import { invoke } from "@tauri-apps/api/core";
import { writable, type Writable } from "svelte/store";
import type { Locater } from "../../src-tauri/bindings/Locater";
import { locaterToUrl } from "./locater";

export type Platform = "tab" | "window" | "android";

let cached: Platform | null = null;

export function getPlatformName(): Platform {
  if (cached == null) {
    cached = !isTauri()
      ? "tab"
      : // the Android System WebView always carries "Android" in its
        // user agent, desktop WKWebView/WebView2 never do, so platform
        // detection needs no round trip to the backend
        navigator.userAgent.includes("Android")
        ? "android"
        : "window";
  }
  return cached;
}

export function isTauri(): boolean {
  return !!(window as unknown as any).__TAURI_INTERNALS__;
}

export let platform: Writable<Platform> = writable(getPlatformName());

export async function openExternal(locater: Locater) {
  if (getPlatformName() == "tab") {
    window.open(locaterToUrl(locater), "_blank");
  } else {
    invoke("open_window", { locater });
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
