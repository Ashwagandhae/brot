<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type { Note } from "../../src-tauri/bindings/Note";

  import Editor from "./Editor.svelte";

  import type { ActionRegistryManager } from "./actions";
  import { platform } from "./platform";
  import Title from "./Title.svelte";
  import { getPathContext, pathToTitleString, pathToUrl } from "./path";
  import Icon from "./Icon.svelte";
  import { msg } from "./message";
  import { getComponentPaletteContext } from "./componentPalette";
  import { withProps } from "./componentProps";
  import CheckerEdit from "./CheckerEdit.svelte";
  import TextChecker from "./TextChecker.svelte";
  import { parseTitleFromString } from "./parse";
  import TitleOutputDisplay from "./TitleOutputDisplay.svelte";
  import { TagSuggestionProvider } from "./suggestion";
  import { getFocusStateContext } from "./focus";
  import type { HistoryEntry } from "../../src-tauri/bindings/HistoryEntry";
  import HistoryPalette from "./HistoryPalette.svelte";
  import {
    formatCommitTimes,
    historyDateProvider,
    historyDiffProvider,
  } from "./history";
  let {
    path,
    registry = $bindable(),
    onfocus,
    focused,
    autofocus,
    canMinimize,
    minimized = $bindable(false),
  }: {
    path: string;
    registry: ActionRegistryManager;
    onfocus?: () => void;
    focused: boolean;
    autofocus?: boolean;
    canMinimize?: boolean;
    minimized?: boolean;
    saveUnsaved?: () => Promise<void>;
  } = $props();

  let note: Note | null = $state(null);
  let editor: Editor | null = $state(null);
  let initContent: string | null = $state(null);
  let focusState = getFocusStateContext();

  let componentPaletteContext = getComponentPaletteContext();
  let pathContext = getPathContext();

  const defaultEditorFontSize = 16;
  let editorFontSize: number = $state(defaultEditorFontSize);
  onMount(() => {
    registry.add({
      editNoteTitle: () => {
        editTitle();
      },
      getNoteTitle: () => pathToTitleString(path),
      toggleNoteMinimized: () => toggleMinimize(),
      saveNote: async () => {
        if (editor == null) return;
        let content = editor.getContent();
        let { format } = await import("@typstyle/typstyle-wasm-bundler");
        let formattedContent = format(content, { max_width: 200 });
        formattedContent = formattedContent.trimEnd();
        editor.setContent(formattedContent);
        await saveNote();
        saved = true;
      },
      saveAndCommit: async () => {
        await registry.get("saveNote")?.();
        await msg("gitCommit");
      },
      focusScrollNote: () => focusNote(true),
      focusNote: () => focusNote(false),
      focusNoteEnd: async () => {
        const view = await registry.get("getEditor")?.();
        if (view == null) return;
        view.focus();
      },
      copyUrl: () => {
        navigator.clipboard.writeText(pathToUrl(path));
      },
      increaseEditorFontSize() {
        editorFontSize = Math.round(editorFontSize * 1.25);
      },

      reduceEditorFontSize() {
        editorFontSize = Math.round(editorFontSize * 0.8);
      },

      resetEditorFontSize() {
        editorFontSize = defaultEditorFontSize;
      },

      toggleHistoryMode: async () => {
        if (historyView != null) {
          exitHistory();
          return;
        }
        if (editor == null) return;
        // start at the newest entry whose content differs from the
        // current text, so opening history always shows a change
        const entries = await historyEntries();
        const current = editor.getContent();
        for (let index = 0; index < entries.length; index++) {
          const content = await msg("getNoteAtCommit", {
            path,
            commitId: entries[index].commitId,
          });
          if (content != null && content !== current) {
            historyView = { entries, index, content };
            editor.setHistoryOriginal(content);
            return;
          }
        }
        await showHistoryEntry(entries, 0);
      },
      previousHistoryEntry: () => {
        if (historyView == null) return;
        showHistoryEntry(historyView.entries, historyView.index + 1);
      },
      nextHistoryEntry: () => {
        if (historyView == null) return;
        showHistoryEntry(historyView.entries, historyView.index - 1);
      },
      previousHistoryDay: () => jumpHistoryDay(1),
      nextHistoryDay: () => jumpHistoryDay(-1),
      restoreHistoryEntry: () => {
        if (historyView == null || editor == null) return;
        // a plain doc replacement: the autosave and the git manager's
        // auto-commit record it as a new commit, history stays intact
        const content = historyView.content;
        exitHistory();
        editor.setContent(content);
      },
      searchHistoryBefore: () => openHistorySearch("before"),
      searchHistoryAfter: () => openHistorySearch("after"),
      searchHistoryDiff: () => openHistorySearch("diff"),
      searchHistoryDiffMinus: () => openHistorySearch("diffMinus"),
    });
  });

  type HistoryView = {
    entries: HistoryEntry[];
    index: number;
    content: string;
  };
  let historyView: HistoryView | null = $state(null);

  async function historyEntries(): Promise<HistoryEntry[]> {
    return historyView?.entries ?? (await msg("getNoteHistory", { path }));
  }

  async function showHistoryEntry(entries: HistoryEntry[], index: number) {
    if (editor == null || entries.length === 0) return;
    index = Math.max(0, Math.min(entries.length - 1, index));
    const content = await msg("getNoteAtCommit", {
      path,
      commitId: entries[index].commitId,
    });
    if (content == null) return;
    historyView = { entries, index, content };
    editor.setHistoryOriginal(content);
  }

  function exitHistory() {
    historyView = null;
    editor?.setHistoryOriginal(null);
  }

  /**
   * Goes to the closest entry at least one calendar day older
   * (direction 1, entries are newest first) or newer (direction -1)
   * than the shown one.
   */
  function jumpHistoryDay(direction: 1 | -1) {
    if (historyView == null) return;
    const { entries, index } = historyView;
    const day = (timeMs: number) => new Date(timeMs).setHours(0, 0, 0, 0);
    const shownDay = day(entries[index].timeMs);
    for (
      let i = index + direction;
      i >= 0 && i < entries.length;
      i += direction
    ) {
      const entryDay = day(entries[i].timeMs);
      if (direction === 1 ? entryDay < shownDay : entryDay > shownDay) {
        showHistoryEntry(entries, i);
        return;
      }
    }
  }

  async function openHistorySearch(
    kind: "before" | "after" | "diff" | "diffMinus",
  ) {
    const entries = await historyEntries();
    if (entries.length === 0) return;
    const provider =
      kind === "before" || kind === "after"
        ? historyDateProvider(entries, kind)
        : historyDiffProvider(entries, kind === "diffMinus");
    componentPaletteContext()(
      withProps(HistoryPalette<number>, {
        provider,
        onpick: (index: number) => showHistoryEntry(entries, index),
      }),
    );
  }

  onMount(async () => {
    note = await msg("getNote", { path });
    if (note != null) {
      initContent = note.content;
      await tick();
      await registry.get("getEditor")?.();
      if (autofocus && !$focusState.ignoreAutoFocus) {
        focusNote(false);
      }
    }
  });

  async function saveNote() {
    if (note == null) return;
    if (editor == null) return;
    note.content = editor.getContent();
    await msg("updateNote", { path, note });
  }

  let saved = $state(true);
  let interval = setInterval(async () => {
    await saveUnsaved();
  }, 1000);
  onDestroy(() => {
    clearInterval(interval);
  });
  async function saveUnsaved() {
    if (note == null) return;
    if (!saved) {
      await saveNote();
    }
    saved = true;
  }
  export async function beforeClose() {
    await saveUnsaved();
    if (editor != null) {
      console.log("called beforeClose on editor");
      await editor.beforeClose();
    }
  }

  function handleUpdate() {
    saved = false;
  }

  async function handleSelectionChange() {
    if (note == null) return;
    let editor = await registry.get("getEditor")?.();
    if (editor == null) return;
  }

  function editTitle() {
    componentPaletteContext()(
      withProps(CheckerEdit<string, string>, {
        checker: withProps(TextChecker<string>, {
          suggestionProvider: new TagSuggestionProvider(),
        }),
        init: pathToTitleString(path),
        setVal: async (newTitle: string) => {
          let newPath = await msg("updatePath", {
            currentPath: path,
            newTitle,
          });
          if (newPath != null) {
            pathContext.setPath(path, newPath);
          }
        },
        toVal: parseTitleFromString,
        outputDisplay: withProps(TitleOutputDisplay, {}),
      }),
    );
  }

  async function focusNote(scroll: boolean) {
    console.log("focusing note");
    let editor = await registry.get("getEditor")?.();
    if (editor != null) {
      editor.focus();
    }

    if (scroll) {
      element?.scrollIntoView();
    }
  }

  $effect(() => {
    if (!focused) {
      (async () => {
        let editor = await registry.get("getEditor")?.();
        editor?.contentDOM.blur();
      })();
    }
  });

  let lastMinimized = false;
  $effect(() => {
    if (!minimized && lastMinimized && focused) {
      setTimeout(() => {
        // need to set timeout because editorview is created async
        focusNote(false);
      }, 0);
    }
    lastMinimized = minimized;
  });

  function toggleMinimize() {
    if (!minimized && editor != null) {
      initContent = editor.getContent();
    }
    minimized = !minimized;
  }

  let element: HTMLElement | null = $state(null);
</script>

<div
  class="top"
  bind:this={element}
  class:focused
  style="--font-size: {editorFontSize}px"
>
  <div class="topBar" class:window={$platform == "window"}>
    <button class="titleBack" onclick={editTitle}>
      <Title {path} level={2}></Title>
    </button>
    {#if historyView != null}
      <span class="historyTime">
        {formatCommitTimes(historyView.entries)[historyView.index]}
      </span>
    {/if}
    <div class="tools">
      {#if canMinimize}
        <button
          class="minimize hidden"
          aria-label="minimize"
          onclick={toggleMinimize}
        >
          {#if minimized}
            <Icon name="triangleDown"></Icon>
          {:else}
            <Icon name="triangleUp"></Icon>
          {/if}
        </button>
      {/if}
    </div>
  </div>

  {#if !minimized || !canMinimize}
    <div class="content">
      {#if note == null || initContent == null}
        <p>no note found</p>
      {:else}
        <Editor
          {initContent}
          bind:registry
          {onfocus}
          onupdate={handleUpdate}
          onselectionchange={handleSelectionChange}
          bind:this={editor}
        ></Editor>
      {/if}
    </div>
  {/if}
</div>

<style>
  .top {
    display: flex;
    flex-direction: column;
    width: 100%;
    align-items: center;
  }

  .content {
    /* horizontal padding lives in the editor theme's .cm-content, so
       the history change gutter can occupy it without moving text */
    overflow: scroll;
    position: relative;
    box-sizing: border-box;
    width: 100%;
  }
  .topBar {
    top: 0;
    position: sticky;

    display: flex;
    flex-direction: row;

    /* padding: 4px; */
    pointer-events: none;
    width: 100%;
    height: 28px;
    box-sizing: border-box;
    overflow: visible;

    /* justify-content: center; */

    z-index: 10;

    align-items: center;
    gap: 4px;
    padding: 0 3px;
  }

  .topBar > :global(*) {
    pointer-events: all;
  }

  .titleBack {
    flex: 1;
    overflow: scroll;
    background: none;
    color: var(--text-weak);
  }
  .focused .titleBack {
    color: var(--text);
  }
  .titleBack::-webkit-scrollbar {
    display: none; /* Safari & Chrome */
  }

  .historyTime {
    font-family: var(--code-font);
    font-size: 12px;
    color: var(--text-weak);
    white-space: nowrap;
    padding: 2px 6px;
  }

  button.minimize {
    height: 20px;
    width: 20px;

    display: flex;
    align-items: center;
    justify-content: center;

    font-size: 1rem;
    border-radius: 50%;
    pointer-events: all;
    padding: 5px;
  }
  .tools {
    position: absolute;
    right: 4px;
    top: 4px;
  }
</style>
