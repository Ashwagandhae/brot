<script lang="ts">
  import "@fontsource-variable/atkinson-hyperlegible-next";
  import "@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css";
  import "@fontsource-variable/jetbrains-mono";

  import { errorMessage } from "$lib/error";
  import { openExternal, platform, updateWindowState } from "$lib/platform";
  import "../global.css";

  import { goto } from "$app/navigation";

  import {
    ActionRegistryManager,
    setActionRegistryContext,
    type ParsedPartialAction,
  } from "$lib/actions";
  import { locaterToUrl } from "$lib/locater";
  import Palette from "$lib/Palette.svelte";
  import {
    setViewStateContext,
    toLocater,
    type ViewState,
  } from "$lib/viewState";
  import WindowButtons from "$lib/WindowButtons.svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { onDestroy, onMount } from "svelte";
  import { writable, type Writable } from "svelte/store";
  import type { Locater } from "../../src-tauri/bindings/Locater";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import {
    setComponentPaletteContext,
    type OpenComponentPalette,
  } from "$lib/componentPalette";
  import { setTagConfigsContext, type TagConfigs } from "$lib/tagConfig";
  import { msg } from "$lib/message";
  import { type FocusState, setFocusStateContext } from "$lib/focus";
  import { initSync, requestSync } from "$lib/sync";

  let { children } = $props();

  let viewState: Writable<ViewState | null> = writable(null);
  setViewStateContext(viewState);

  let registry: ActionRegistryManager = new ActionRegistryManager();
  setActionRegistryContext(registry);

  let tagConfigs: TagConfigs = $state({});
  setTagConfigsContext(() => tagConfigs);

  let focusState: Writable<FocusState> = writable({ ignoreAutoFocus: false });
  setFocusStateContext(focusState);

  let unlisten = () => {};
  let unlistenSync = () => {};
  onMount(async () => {
    if ($platform == "window") {
      unlisten = await listen("search", () => {
        console.log("received event search");
        if (getCurrentWindow().label != "pinned") return;
        focusState.update((f) => {
          f.ignoreAutoFocus = true;
          return f;
        });
        search();
      });
      await invoke("set_event_ready");
    }
    unlistenSync = await initSync({
      onFilesChanged: () => {
        registry.get("refresh")?.();
      },
    });
    tagConfigs = await msg("getTagConfigs");
  });
  onDestroy(() => {
    unlisten();
    unlistenSync();
  });

  let title: string | null = $derived.by(() => {
    if ($viewState == null) return null;
    switch ($viewState.type) {
      case "note":
        return registry.get("getNoteTitle")?.() ?? "note not found";
      case "pinned":
        return "pinned";
      case "settings":
        return "settings";
      case "new":
        return "new";
    }
  });

  $effect(() => {
    if (title == null) return;
    if ($platform != "window") return;
    getCurrentWindow().setTitle(title);
  });
  registry.add({
    goto: (
      shouldOpenExternal,
      locater: Locater,
      selection: { from: number; to: number },
    ) => {
      const sel = locater.startsWith("note:")
        ? `${selection.from}:${selection.to}`
        : null;
      if (shouldOpenExternal) {
        openExternal(locater, sel);
      } else {
        const url = locaterToUrl(locater);
        goto(sel == null ? url : `${url}&sel=${sel}`);
      }
      return;
    },
    saveWindowState: () => {
      if ($viewState == null) return;
      updateWindowState(toLocater($viewState));
      return;
    },

    toggleFloating: () => {
      let win = getCurrentWindow();
      win.isAlwaysOnTop().then((val) => {
        win.setAlwaysOnTop(!val);
      });
    },
    newFromSnippet: (shouldOpenExternal) => {
      if (shouldOpenExternal) {
        openExternal("new", null, "snippet=");
      } else {
        goto("/new?snippet=");
      }
    },
    historyBack: () => {
      history.back();
    },
    historyForward: () => {
      history.forward();
    },

    refreshTagConfigs: async () => {
      tagConfigs = await msg("getTagConfigs");
    },
    sync: () => {
      requestSync();
    },
  });

  let paletteActive: boolean = $state(false);

  $effect(() => {
    if (!paletteActive) {
      focusState.update((f) => {
        if (!f.ignoreAutoFocus) return f;
        f.ignoreAutoFocus = false;
        return f;
      });
    }
  });
  let runAction: (action: ParsedPartialAction) => void = $state(() => {});
  let search: () => void = $state(() => {});
  let openComponentPalette: OpenComponentPalette = $state(() => {});
  setComponentPaletteContext(() => openComponentPalette);
</script>

<svelte:head>
  {#if title != null}
    <title>{title}</title>
  {:else}
    <title>brot</title>
  {/if}
</svelte:head>
<WindowButtons {runAction} {paletteActive}>
  {@render children()}
</WindowButtons>
{#if $errorMessage != null}
  <p class="err">{$errorMessage}</p>
{/if}

<Palette
  {registry}
  bind:paletteActive
  bind:runAction
  bind:search
  bind:openComponentPalette
></Palette>

<style>
  .err {
    color: red;
    position: fixed;
    bottom: 0;
    z-index: 9999;
  }
</style>
