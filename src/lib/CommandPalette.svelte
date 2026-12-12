<script lang="ts" generics="T">
  import { onDestroy } from "svelte";
  import type { CommandProvider, CommandChoice } from "./command";
  import CommandChoiceComp from "./CommandChoice.svelte";
  import TextBar from "./TextBar.svelte";

  let {
    provider,
    onfinish,
    focusSearch = $bindable(null),
  }: {
    provider: CommandProvider<T>;
    onfinish?: (command: T | null) => void;
    focusSearch?: null | (() => void);
  } = $props();

  let search: string = $state("");

  let selectedIndex: number = $state(0);
  let commands: CommandChoice<T>[] = $state([]);

  $effect(() => {
    const searched = search;
    (async () => {
      const result = await provider.search(searched, 0, 10);
      // don't let a slow response clobber a newer query's results
      if (searched === search) {
        commands = result;
      }
    })();
  });

  $effect(() => {
    search;
    selectedIndex = 0;
  });

  onDestroy(() => {
    onfinish?.(null);
  });

  async function handleKeydown(event: KeyboardEvent) {
    let newSelectedIndex = selectedIndex;
    if (event.key == "ArrowUp") {
      newSelectedIndex -= 1;
      event.preventDefault();
    } else if (event.key == "ArrowDown") {
      newSelectedIndex += 1;
      event.preventDefault();
    }
    if (newSelectedIndex >= commands.length) {
      const start = commands.length;
      const searched = search;
      let newCommands = await provider.search(search, start, start + 10);
      // drop concurrent/stale fetches of the same page
      if (commands.length === start && searched === search) {
        commands = [...commands, ...newCommands];
      }
    }
    selectedIndex = Math.max(
      0,
      Math.min(commands.length - 1, newSelectedIndex),
    );
  }

  focusSearch = () => {
    searchElement?.focus();
  };

  let choices: HTMLElement | null = $state(null);
  let searchElement: HTMLInputElement | undefined = $state(undefined);
</script>

<TextBar
  bind:value={search}
  bind:element={searchElement}
  autofocus
  oncancel={() => {
    onfinish?.(null);
  }}
  onaccept={() => {
    if (selectedIndex >= commands.length) {
      onfinish?.(null);
      return;
    }
    onfinish?.(commands[selectedIndex].payload);
  }}
  onkeydown={handleKeydown}
></TextBar>
<div class="choices" bind:this={choices}>
  {#each commands as command, index (index)}
    <CommandChoiceComp
      selected={selectedIndex == index}
      {command}
      container={choices}
      onclick={() => {
        onfinish?.(commands[index].payload);
      }}
    ></CommandChoiceComp>
  {/each}
</div>

<style>
  div.choices {
    max-height: calc(32px * 10);
    overflow: scroll;
  }
</style>
