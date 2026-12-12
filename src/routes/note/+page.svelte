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
        // the recreated note settles in stages (content, fonts,
        // previews); hold the scroll position until it sticks
        const main = document.querySelector("main");
        const scrollTop = main?.scrollTop ?? 0;
        refreshKey = !refreshKey;
        if (main == null || scrollTop === 0) return;
        let frames = 0;
        let cancelled = false;
        const cancel = () => {
          cancelled = true;
        };
        for (const event of ["wheel", "touchstart", "keydown"]) {
          main.addEventListener(event, cancel, { once: true, passive: true });
        }
        const restore = () => {
          if (cancelled) return;
          if (Math.abs(main.scrollTop - scrollTop) > 1) {
            main.scrollTop = scrollTop;
          }
          if (++frames < 40) requestAnimationFrame(restore);
        };
        requestAnimationFrame(restore);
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
    if (sel == null || view == null) return;
    const [from, to] = sel.split(":").map(Number);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    let cancelled = false;
    const select = () => {
      const max = view.state.doc.length;
      const anchor = Math.min(from, max);
      const head = Math.min(to, max);
      view.dispatch({
        selection: { anchor, head },
        effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      });
      return { anchor, head };
    };
    // the view may not be attached yet (mobile mounts slower), and
    // focusing can reset the selection; retry and re-assert once
    const apply = () => {
      if (cancelled) return;
      if (!view.dom.isConnected) {
        requestAnimationFrame(apply);
        return;
      }
      const { anchor, head } = select();
      view.focus();
      requestAnimationFrame(() => {
        if (cancelled) return;
        const main = view.state.selection.main;
        if (main.anchor !== anchor || main.head !== head) select();
      });
    };
    apply();
    return () => {
      cancelled = true;
    };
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
