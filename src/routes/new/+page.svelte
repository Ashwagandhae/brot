<script lang="ts">
  import { goto } from "$app/navigation";
  import { getViewStateContext } from "$lib/viewState";
  import { onDestroy, onMount } from "svelte";
  import { msg } from "$lib/message";
  import { getComponentPaletteContext } from "$lib/componentPalette";
  import { withProps } from "$lib/componentProps";
  import CheckerEdit from "$lib/CheckerEdit.svelte";
  import TextChecker from "$lib/TextChecker.svelte";
  import TitleOutputDisplay from "$lib/TitleOutputDisplay.svelte";
  import { parseTitleFromString } from "$lib/parse";
  import { TagSuggestionProvider } from "$lib/suggestion";
  import { onBeforeClose } from "$lib/beforeClose";

  let viewState = getViewStateContext();
  $viewState = { type: "new" };

  async function createAndGotoNote(title: string) {
    let path = await msg("createNote", { title });
    if (path == null) {
      openTitlePalette();
      return;
    }
    goto(`./note?p=${path}`);
  }

  let componentPaletteContext = getComponentPaletteContext();
  function openTitlePalette() {
    componentPaletteContext()(
      withProps(CheckerEdit<string, string>, {
        checker: withProps(TextChecker<string>, {
          suggestionProvider: new TagSuggestionProvider(),
        }),
        init: "",
        setVal: async (newTitle: string) => {
          createAndGotoNote(newTitle);
        },
        toVal: parseTitleFromString,
        outputDisplay: withProps(TitleOutputDisplay, {}),
      }),
    );
  }
  onMount(() => {
    setTimeout(openTitlePalette, 0);
  });
  let unlistenBeforeClose = onBeforeClose(async () => {
    console.log("on before close received in new");
  });
  onDestroy(async () => (await unlistenBeforeClose)?.());
</script>

<div class="top"></div>

<style>
  .top {
    display: flex;
    flex-direction: column;
    width: 100%;
    align-items: center;
  }
</style>
