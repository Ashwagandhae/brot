<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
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
  import { errorMessage } from "$lib/error";
  import { makeArgPrompt } from "$lib/promptArg";
  import { evaluateSnippetForNote } from "$lib/snippet";

  let viewState = getViewStateContext();
  $viewState = { type: "new" };

  /// content and selection come along when the note starts from a snippet
  type NoteBody = {
    snippetPath: string;
    content: string;
    selection: { from: number; to: number };
  } | null;

  async function createAndGotoNote(title: string, body: NoteBody) {
    let path = await msg("createNote", { title });
    if (path == null) {
      openTitlePalette(title, body);
      return;
    }
    if (body == null) {
      goto(`./note?p=${path}`);
      return;
    }
    await msg("updateNote", { path, note: { content: body.content } });
    msg("markSnippetUsed", { path: body.snippetPath, usage: "new" }).catch(
      () => {},
    );
    goto(`./note?p=${path}&sel=${body.selection.from}:${body.selection.to}`);
  }

  let componentPaletteContext = getComponentPaletteContext();
  function openTitlePalette(init = "", body: NoteBody = null) {
    componentPaletteContext()(
      withProps(CheckerEdit<string, string>, {
        checker: withProps(TextChecker<string>, {
          suggestionProvider: new TagSuggestionProvider(),
        }),
        init,
        setVal: async (newTitle: string) => {
          createAndGotoNote(newTitle, body);
        },
        toVal: parseTitleFromString,
        outputDisplay: withProps(TitleOutputDisplay, {}),
      }),
    );
  }
  /// ?snippet=<path> creates the note from that snippet; ?snippet=
  /// (empty) asks which snippet first. The title lands prefilled in the
  /// title palette for the user to adjust.
  async function newFromSnippet(snippetPath: string) {
    const prompt = makeArgPrompt((withProps) =>
      componentPaletteContext()(withProps),
    );
    try {
      const path =
        snippetPath !== ""
          ? snippetPath
          : await prompt("snippetPath", { usage: "new" });
      if (path == null) {
        openTitlePalette();
        return;
      }
      const evaluated = await evaluateSnippetForNote(path, prompt);
      if (evaluated == null) {
        openTitlePalette();
        return;
      }
      openTitlePalette(evaluated.title ?? "", {
        snippetPath: path,
        content: evaluated.text,
        selection: evaluated.selection,
      });
    } catch (e) {
      errorMessage.set(e instanceof Error ? e.message : "snippet failed");
    }
  }

  onMount(() => {
    const snippet = page.url.searchParams.get("snippet");
    setTimeout(() => {
      if (snippet != null) {
        newFromSnippet(snippet);
      } else {
        openTitlePalette();
      }
    }, 0);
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
