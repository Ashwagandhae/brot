<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import {
    foldAll,
    foldedRanges,
    syntaxTree,
    toggleFold,
    unfoldAll,
  } from "@codemirror/language";
  import {
    cachedPlatformName,
    getPlatformName,
    isTauri,
    type Platform,
  } from "./platform";

  import { type ActionRegistryManager } from "./actions";

  import { EditorView } from "codemirror";
  import { typstishLivePreview } from "./editor";
  import { updateSourcePlugin } from "./editor/previewExtension";
  import {
    copySelectionHtml as copySelectionHtmlCmd,
    copySelectionRich as copySelectionRichCmd,
    copySelectionMarkdown as copySelectionMarkdownCmd,
  } from "./editor/copySelection";
  import {
    pasteRich as pasteRichCmd,
    pasteHtml as pasteHtmlCmd,
    pasteMarkdown as pasteMarkdownCmd,
  } from "./editor/pasteSelection";
  import { Compartment, Transaction } from "@codemirror/state";
  import {
    goToNextChunk,
    goToPreviousChunk,
    unifiedMergeView,
  } from "@codemirror/merge";
  import {
    helixModeInfo,
    helixRedo,
    helixSetMajorMode,
    helixUndo,
    type HelixMajorMode,
    type HelixModeInfo,
    type HistoryAction,
  } from "./editor/helix/lib";
  import ModeBar from "./ModeBar.svelte";

  let {
    initContent,
    registry = $bindable(),
    onupdate,
    onfocus,
    onselectionchange,
  }: {
    initContent: string;
    registry: ActionRegistryManager;
    onupdate?: () => void;
    onfocus?: () => void;
    onselectionchange?: () => void;
  } = $props();

  const historyActionKeys = {
    toggle: "toggleHistoryMode",
    next: "nextHistoryEntry",
    previous: "previousHistoryEntry",
    nextDay: "nextHistoryDay",
    previousDay: "previousHistoryDay",
    timeBefore: "searchHistoryBefore",
    timeAfter: "searchHistoryAfter",
    diff: "searchHistoryDiff",
    diffMinus: "searchHistoryDiffMinus",
    restore: "restoreHistoryEntry",
  } as const;

  function handleHistoryAction(action: HistoryAction) {
    // chunk navigation is an editor-internal command, the rest are
    // registry actions registered by NoteView
    if (action === "nextChange" || action === "previousChange") {
      if (view == null) return;
      const command = action === "nextChange" ? goToNextChunk : goToPreviousChunk;
      command({ state: view.state, dispatch: view.dispatch });
      return;
    }
    registry.get(historyActionKeys[action])?.();
  }

  let view: EditorView | null = null;
  let viewPromise: Promise<EditorView> | null = null;
  let element: HTMLElement;
  let modeInfo: HelixModeInfo | null = $state(null);

  function setMajorMode(major: HelixMajorMode) {
    if (view == null) return;
    helixSetMajorMode(view, major);
    if (major === "insert") view.focus();
  }

  export async function beforeClose() {
    if (view == null) return;
    let plugin = view.plugin(updateSourcePlugin);
    if (plugin == null) return;
    await plugin.api.closeEditorView();
    return;
  }

  export function getContent() {
    return view!.state.doc.toString();
  }

  const historyCompartment = new Compartment();
  let historyActive = $state(false);

  export function setHistoryOriginal(content: string | null) {
    if (view == null) return;
    historyActive = content != null;
    view.dispatch({
      effects: historyCompartment.reconfigure(
        content == null
          ? []
          : unifiedMergeView({ original: content, mergeControls: false }),
      ),
    });
  }

  export function setContent(content: string) {
    if (view == null) return;

    const { anchor, head } = view.state.selection.main;
    const newLength = content.length;
    let main = document.querySelector("main");
    let scrollTop = main?.scrollTop;

    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: content,
      },
      annotations: Transaction.userEvent.of("input.format"),
      selection: {
        anchor: Math.min(anchor, newLength),
        head: Math.min(head, newLength),
      },
    });
    requestAnimationFrame(() => {
      if (main != null && scrollTop != null) {
        main.scrollTop = scrollTop;
      }
    });
  }
  function initRegistry(editor: Promise<EditorView>) {
    registry.add({
      getEditor: () => editor,
      toggleFold() {
        if (view == null) return;
        toggleFold(view);
      },
      toggleFoldAll() {
        if (view == null) return;
        const state = view.state;
        let folded = foldedRanges(state);
        if (folded.size == 0) {
          foldAll(view);
        } else {
          unfoldAll(view);
        }
      },
      copySelectionHtml() {
        if (view == null) return;
        copySelectionHtmlCmd(view);
      },
      copySelectionRich() {
        if (view == null) return;
        copySelectionRichCmd(view);
      },
      copySelectionMarkdown() {
        if (view == null) return;
        copySelectionMarkdownCmd(view);
      },
      pasteRich() {
        if (view == null) return;
        pasteRichCmd(view);
      },
      pasteHtml() {
        if (view == null) return;
        pasteHtmlCmd(view);
      },
      pasteMarkdown() {
        if (view == null) return;
        pasteMarkdownCmd(view);
      },
      undo() {
        if (view == null) return;
        helixUndo(view);
      },
      redo() {
        if (view == null) return;
        helixRedo(view);
      },
    });
  }
  function createView(platformName: Platform): EditorView {
    const android = platformName == "android";
    view = new EditorView({
      doc: initContent,
      extensions: [
        ...(android
          ? [
              EditorView.domEventHandlers({
                dragstart: (event) => {
                  event.preventDefault();
                  return true;
                },
              }),
            ]
          : []),
        typstishLivePreview({
          helix: true,
          imeKeys: android,
          history: handleHistoryAction,
          linkHandler: (url) => {
            if (isTauri()) {
              openUrl(url);
            } else {
              let newTab = window.open(url, "_blank");
              newTab?.focus();
            }
          },
          commands: [
            {
              name: "write",
              aliases: ["w"],
              help: "Write changes to disk",
              handler(view, args) {
                registry.get("saveNote")?.();
              },
            },
            {
              name: "ast",
              aliases: [],
              help: "Print ast to console",
              handler(view, args) {
                console.log(syntaxTree(view.state).toString());
              },
            },
          ],
        }),
        historyCompartment.of([]),
        EditorView.updateListener.of((update) => {
          if (android) {
            modeInfo = helixModeInfo(update.state);
          }
          if (update.docChanged) {
            onupdate?.();
          }
          if (update.focusChanged && update.view.hasFocus) {
            onfocus?.();
          }
          if (update.selectionSet) {
            onselectionchange?.();
          }
        }),
        EditorView.cursorScrollMargin.of({
          x: 0,
          y: 100,
        }),
      ],
      parent: element,
    });
    if (android) {
      helixSetMajorMode(view, "insert");
      modeInfo = helixModeInfo(view.state);
    }
    return view;
  }
  onMount(() => {
    const cached = cachedPlatformName();
    viewPromise =
      cached != null
        ? Promise.resolve(createView(cached))
        : getPlatformName().then(createView);
    initRegistry(viewPromise);
  });
  onDestroy(() => {
    view?.destroy();
  });
</script>

<div id="view" class:history={historyActive} bind:this={element}></div>
{#if modeInfo != null}
  <ModeBar mode={modeInfo} onswitch={setMajorMode} />
{/if}

<style>
  :global(:focus) {
    outline: none;
  }

  /* a 4px bar at the left edge plus 4px of padding keeps the text at
     the same spot as the full 8px padding outside history mode; no
     background, so only the green/red change markers show */
  #view.history :global(.cm-content) {
    padding-left: 4px;
  }
  #view.history :global(.cm-gutters) {
    border-right: none;
    background: none;
  }
  #view.history :global(.cm-changeGutter) {
    width: 4px;
    padding-left: 0;
  }
</style>
