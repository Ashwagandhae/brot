<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import NoteView from "$lib/NoteView.svelte";
  import ScrollPadding from "$lib/ScrollPadding.svelte";
  import {
    getActionRegistryContext,
    ArgsFilter,
    ActionRegistryManager,
  } from "$lib/actions";
  import { onBeforeClose } from "$lib/beforeClose";

  import { getPathHues, setCssVarsFromHues, setPathContext } from "$lib/path";
  import { getTagConfigsContext } from "$lib/tagConfig";
  import { getViewStateContext } from "$lib/viewState";
  import { onDestroy } from "svelte";
  import { EditorView } from "codemirror";

  let viewState = getViewStateContext();

  let registry = getActionRegistryContext();

  let path = $derived(page.url.searchParams.get("p") ?? "");
  $effect(() => {
    $viewState = { type: "note", path };
  });

  registry.add(
    {
      refreshPage: async () => {
        refreshKey = !refreshKey;
      },
    },
    {
      toggleNoteMinimized: () => ArgsFilter.alwaysMatch,
    },
  );
  let noteRegistry = new ActionRegistryManager();
  registry.setOverride(noteRegistry);

  setPathContext({
    setPath: (_, to) => {
      goto("/note?p=" + to);
    },
  });

  let tagConfigs = getTagConfigsContext();
  $effect(() => {
    setCssVarsFromHues(getPathHues(path, tagConfigs()), document.body);
  });
  let unlistenBeforeClose = onBeforeClose(async () => {
    await noteView?.beforeClose();
  });
  onDestroy(async () => (await unlistenBeforeClose)?.());

  let refreshKey = $state(false);
  let noteView: NoteView | null = $state(null);

  let editorView: EditorView | null = $state(null);
  $effect(() => {
    const sel = page.url.searchParams.get("sel");
    const view = editorView;
    if (sel == null || view == null || !view.dom.isConnected) return;
    const [from, to] = sel.split(":").map(Number);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    const max = view.state.doc.length;
    view.dispatch({
      selection: {
        anchor: Math.min(from, max),
        head: Math.min(to, max),
      },
      effects: EditorView.scrollIntoView(Math.min(from, max), {
        y: "center",
      }),
    });
    view.focus();
  });
</script>

{#key refreshKey}
  {#key path}
    <NoteView
      {path}
      registry={noteRegistry}
      focused={true}
      autofocus
      bind:this={noteView}
      canMinimize={false}
      oneditorready={(view) => (editorView = view)}
    ></NoteView>
  {/key}
{/key}
<ScrollPadding
  onclick={() => {
    registry.get("focusNoteEnd")?.();
  }}
></ScrollPadding>
