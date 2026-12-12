<script lang="ts">
  import { onDestroy } from "svelte";
  import type { ArgType } from "./actions";
  import type { ArgTypesMap } from "./arg";
  import { argPaletteMap } from "./argPaletteMap";

  let {
    argType,
    onvalue,
    onfinish,
    paletteProps,
  }: {
    argType: ArgType;
    /// called exactly once, with null when the palette is dismissed
    onvalue: (value: ArgTypesMap[ArgType] | null) => void;
    onfinish: () => void;
    /// per-call overrides for the arg palette's props
    paletteProps?: Record<string, unknown>;
  } = $props();

  let sent = false;
  function send(value: ArgTypesMap[ArgType] | null) {
    if (sent) return;
    sent = true;
    onvalue(value);
  }

  const { Component, props: boundProps } = argPaletteMap[argType];

  onDestroy(() => send(null));
</script>

<Component
  {...boundProps}
  {...paletteProps}
  onfinish={(value: ArgTypesMap[ArgType] | null) => {
    send(value);
    onfinish();
  }}
></Component>
