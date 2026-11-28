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
  import { Transaction } from "@codemirror/state";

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

  let view: EditorView | null = null;
  let viewPromise: Promise<EditorView> | null = null;
  let element: HTMLElement;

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
    });
  }
  function createView(platformName: Platform): EditorView {
    view = new EditorView({
      doc: initContent,
      extensions: [
        typstishLivePreview({
          helix: platformName != "android",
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
          EditorView.updateListener.of((update) => {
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
      return view;
  }
  onMount(() => {
    // create the view synchronously whenever the platform is already
    // known (always true except the very first mount): an editor that
    // exists by the end of mount cannot lose focus races to later async
    // work, which is what made refreshes land focus on <body>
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

<div id="view" bind:this={element}></div>

<style>
  :global(:focus) {
    outline: none;
  }
</style>
