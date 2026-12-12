<script lang="ts">
  import { onDestroy } from "svelte";
  import type { SearcherId } from "../../src-tauri/bindings/SearcherId";
  import type { SnippetUsage } from "../../src-tauri/bindings/SnippetUsage";
  import type { CommandChoice, CommandProvider } from "./command";
  import CommandPalette from "./CommandPalette.svelte";
  import { msg } from "./message";

  let {
    onfinish,
    usage = "insert",
  }: {
    onfinish: (path: string | null) => void;
    /// which recency ordering to use
    usage?: SnippetUsage;
  } = $props();

  let id: SearcherId | null = null;

  async function searchSnippets(
    search: string,
    start: number,
    end: number,
  ): Promise<CommandChoice<string>[]> {
    id ??= await msg("createSnippetPalette", { usage });
    let matches = await msg("searchPalette", { id, search, start, end });
    if (matches == null) {
      // the searcher id expired; recreate it
      id = await msg("createSnippetPalette", { usage });
      matches = await msg("searchPalette", { id, search, start, end });
    }
    return (matches ?? []).flatMap(({ indices, payload }) => {
      if (payload.path == null) return [];
      return [
        {
          title: payload.title,
          indices,
          icon: payload.icon,
          shortcut: payload.shortcut,
          payload: payload.path,
          // the row renders from `path`, so hand it the snippet title
          // (tags and all, minus -snippet) in path form; its offsets
          // then match the searched title exactly
          path: payload.title.replaceAll(" ", "_"),
          indent: payload.indent,
        },
      ];
    });
  }

  const provider: CommandProvider<string> = { search: searchSnippets };

  onDestroy(() => {
    if (id != null) msg("deletePalette", { id });
  });
</script>

<CommandPalette {provider} {onfinish}></CommandPalette>
