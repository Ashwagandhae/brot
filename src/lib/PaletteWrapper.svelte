<script lang="ts">
  import { onMount, type Snippet } from "svelte";
  import { platform } from "./platform";

  let {
    children,
    hideBack,
    onclick,
  }: {
    children: Snippet;
    hideBack: boolean;
    onclick?: (event: MouseEvent) => void;
  } = $props();

  let element: HTMLElement;

  // while a palette is open, focus belongs inside it; the editor
  // sometimes steals it back right after opening (mostly on mobile)
  function claimFocus() {
    if (element == null || element.contains(document.activeElement)) return;
    const input = element.querySelector("input");
    (input ?? element).focus();
  }
  function handleFocusIn(event: FocusEvent) {
    if (element == null) return;
    if (element.contains(event.target as Node)) return;
    claimFocus();
  }
  onMount(() => {
    // the palette's own autofocus may lose the race against the editor
    // refocusing itself; keep checking briefly after opening
    const timers = [50, 150, 350].map((ms) => setTimeout(claimFocus, ms));
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      for (const timer of timers) clearTimeout(timer);
      document.removeEventListener("focusin", handleFocusIn);
    };
  });
</script>

<button
  class="outer"
  class:hideBack
  class:android={$platform == "android"}
  onclick={(event) => {
    if (event.detail === 0) return;
    if (event.target == element) {
      onclick?.(event);
    }
  }}
  bind:this={element}
>
  <div class="content">
    {@render children()}
  </div>
</button>

<style>
  .outer {
    top: 0;
    width: 100vw;
    height: 100vh;
    position: fixed;
    z-index: 9999;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 20vh;
    box-sizing: border-box;
    background: none;
  }
  .outer.hideBack {
    background: oklch(var(--level-1) 0 0);
  }
  .outer.android {
    padding-top: 10vh;
  }

  .content {
    position: relative;
    width: calc(100% - 16px);
    max-width: 500px;
    box-sizing: border-box;
    background: var(--palette-back);
    border-radius: 8px;
  }
</style>
