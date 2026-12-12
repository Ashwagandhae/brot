<script lang="ts">
  import Icon from "./Icon.svelte";

  let {
    onclick,
    onlongpress,
    icon,
    selected,
  }: {
    onclick?: () => void;
    /// replaces the click when the pointer is held
    onlongpress?: () => void;
    icon: string;
    selected?: boolean;
  } = $props();

  const LONG_PRESS_MS = 500;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let longPressed = false;

  function pointerdown() {
    if (onlongpress == null) return;
    longPressed = false;
    timer = setTimeout(() => {
      longPressed = true;
      onlongpress?.();
    }, LONG_PRESS_MS);
  }

  function cancelTimer() {
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function handleClick() {
    cancelTimer();
    if (longPressed) {
      longPressed = false;
      return;
    }
    onclick?.();
  }

  function handleContextMenu(event: Event) {
    // long-press on mobile also fires contextmenu; the timer already
    // handled it
    if (onlongpress != null) event.preventDefault();
  }
</script>

<button
  onclick={handleClick}
  onpointerdown={pointerdown}
  onpointerleave={cancelTimer}
  onpointercancel={cancelTimer}
  oncontextmenu={handleContextMenu}
  class:selected
>
  <div class="icon">
    <Icon name={icon}></Icon>
  </div>
</button>

<style>
  button {
    width: 100%;
    height: 64px;
    box-sizing: border-box;
    padding: 16px;
    border-radius: 16px;

    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
  }
  button.selected {
    background: var(--back-3);
  }
  .icon {
    width: 24px;
    height: 24px;
  }
</style>
