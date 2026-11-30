<script lang="ts">
  import { onMount } from "svelte";
  import type { HelixMajorMode, HelixModeInfo } from "./editor/helix/lib";

  let {
    mode,
    onswitch,
  }: {
    mode: HelixModeInfo;
    onswitch: (major: HelixMajorMode) => void;
  } = $props();

  const majorModes: { major: HelixMajorMode; label: string }[] = [
    { major: "insert", label: "ins" },
    { major: "normal", label: "nor" },
    { major: "select", label: "sel" },
  ];

  const navButtonsHeight = 64;
  const keyboardThreshold = 100;

  let keyboardInset = $state(0);
  let viewportHeight = $state(0);
  let maxViewportHeight = $state(0);
  onMount(() => {
    const vv = window.visualViewport;
    if (vv == null) return;
    const update = () => {
      keyboardInset = Math.max(
        0,
        window.innerHeight - vv.height - vv.offsetTop,
      );
      viewportHeight = vv.height;
      maxViewportHeight = Math.max(maxViewportHeight, vv.height);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  });

  let keyboardOpen = $derived(
    keyboardInset > keyboardThreshold ||
      viewportHeight < maxViewportHeight - keyboardThreshold,
  );
  let bottom = $derived(
    keyboardInset > keyboardThreshold ? keyboardInset : navButtonsHeight,
  );

  const barHeight = 32;
  $effect(() => {
    const root = document.documentElement.style;
    if (keyboardOpen) {
      root.setProperty("--mode-panel-bottom", `${bottom + barHeight}px`);
    } else {
      root.removeProperty("--mode-panel-bottom");
    }
    return () => root.removeProperty("--mode-panel-bottom");
  });

  function switchMajor(event: Event, major: HelixMajorMode) {
    event.preventDefault();
    onswitch(major);
  }
</script>

{#if keyboardOpen}
  <div class="modeBar" style="bottom: {bottom}px">
    <div class="bubbles">
      {#each majorModes as { major, label } (major)}
        <button
          class="bubble"
          class:active={mode.major === major}
          onpointerdown={(event) => switchMajor(event, major)}
        >
          {label}
        </button>
      {/each}
    </div>
    {#if mode.major !== "insert" && mode.minor != null}
      <button
        class="minor"
        onpointerdown={(event) => switchMajor(event, "normal")}
      >
        {mode.minor}
        <span class="close">×</span>
      </button>
    {/if}
  </div>
{/if}

<style>
  .modeBar {
    position: fixed;
    left: 0;
    right: 0;
    height: 32px; /* keep in sync with barHeight above */
    box-sizing: border-box;
    padding: 0 8px;

    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;

    background: var(--back-1);
    z-index: 100000;

    font-family: var(--code-font);
    font-size: 12px;
  }

  .bubbles {
    display: flex;
    flex-direction: row;
    gap: 2px;
    padding: 2px;
    border-radius: 12px;
    background: var(--back);
  }

  .bubble {
    padding: 2px 10px;
    border-radius: 10px;
    background: none;
    color: var(--text-weak);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .bubble.active {
    background: var(--back-3);
    color: var(--text-strong);
  }

  .minor {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 6px;

    padding: 2px 10px;
    border-radius: 10px;
    background: var(--back-3);
    color: var(--text);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .minor .close {
    color: var(--text-weak);
    font-size: 14px;
    line-height: 1;
    text-transform: none;
  }
</style>
