<script lang="ts" generics="T">
  import CommandPalette from "./CommandPalette.svelte";
  import type { CommandProvider } from "./command";

  let {
    provider,
    onpick,
    onfinish,
  }: {
    provider: CommandProvider<T>;
    onpick: (payload: T) => void;
    onfinish: () => void;
  } = $props();

  // the palette wrapper's onfinish only closes, so route the picked
  // payload out through onpick before closing; CommandPalette fires
  // onfinish again from onDestroy, hence the guard
  let done = false;
  function finish(payload: T | null) {
    if (done) return;
    done = true;
    if (payload != null) onpick(payload);
    onfinish();
  }
</script>

<CommandPalette {provider} focusSearch={null} onfinish={finish}
></CommandPalette>
