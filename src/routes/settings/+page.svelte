<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { Settings } from "../../../src-tauri/bindings/Settings";
  import type { SyncDetail } from "../../../src-tauri/bindings/SyncDetail";
  import { getViewStateContext } from "$lib/viewState";
  import { msg } from "$lib/message";
  import { requestSync, syncStatus } from "$lib/sync";
  import WindowButtons from "$lib/WindowButtons.svelte";
  let viewState = getViewStateContext();
  $viewState = { type: "settings" };

  let settings: Settings = $state({
    notesPath: null,
    windowStates: {},
    gitUrl: null,
    gitUsername: null,
    gitToken: null,
  });

  let syncDetail: SyncDetail | null = $state(null);
  let now = $state(Date.now());

  async function refreshSyncDetail() {
    try {
      syncDetail = await msg("getGitSyncDetail");
    } catch (e) {
      console.error("failed to load sync detail", e);
    }
  }

  let detailInterval = setInterval(() => {
    refreshSyncDetail();
  }, 5000);
  // the ago() times show seconds, so they have to tick every second
  let clockInterval = setInterval(() => {
    now = Date.now();
  }, 1000);
  onDestroy(() => {
    clearInterval(detailInterval);
    clearInterval(clockInterval);
  });

  // refetch immediately when the sync status changes
  $effect(() => {
    $syncStatus;
    refreshSyncDetail();
  });

  onMount(async () => {
    settings = await msg("getSettings");
    await refreshSyncDetail();
  });

  async function updateSettings() {
    await msg("updateSettings", { settings });
    await refreshSyncDetail();
  }

  function ago(ms: number | null | undefined): string {
    if (ms == null) return "never";
    let seconds = Math.max(0, Math.floor((now - ms) / 1000));
    const days = Math.floor(seconds / 86400);
    if (days >= 1) return new Date(ms).toLocaleString();
    const parts: string[] = [];
    const hours = Math.floor(seconds / 3600);
    if (hours > 0) parts.push(`${hours} hr`);
    seconds -= hours * 3600;
    const minutes = Math.floor(seconds / 60);
    if (minutes > 0 || hours > 0) parts.push(`${minutes} min`);
    seconds -= minutes * 60;
    parts.push(`${seconds} sec`);
    return `${parts.join(" ")} ago`;
  }
</script>

<div class="top">
  <form onsubmit={updateSettings}>
    <label>
      notes path
      <input type="text" bind:value={settings.notesPath} />
    </label>
    <label>
      git remote url (https)
      <input type="text" bind:value={settings.gitUrl} />
    </label>
    <label>
      git username
      <input type="text" bind:value={settings.gitUsername} />
    </label>
    <label>
      git access token
      <input type="password" bind:value={settings.gitToken} />
    </label>
    <button type="submit">submit</button>
  </form>

  <h2>sync</h2>
  <div class="sync">
    <p class="status status-{$syncStatus}">
      {$syncStatus}
    </p>
    {#if syncDetail == null}
      <p>loading…</p>
    {:else if !syncDetail.configured}
      <p>
        not configured: set a git remote url above to enable syncing
        {#if syncDetail.remoteUrl == null && syncDetail.repoInitialized}
          (repository exists but has no remote)
        {/if}
      </p>
    {:else}
      <dl>
        <dt>remote</dt>
        <dd class="mono">{syncDetail.remoteUrl}</dd>
        <dt>repository</dt>
        <dd>
          {#if syncDetail.repoInitialized}
            initialized, on branch <span class="mono">{syncDetail.branch}</span>
          {:else}
            not initialized yet (first commit will create it)
          {/if}
        </dd>
        <dt>last sync</dt>
        <dd>
          {ago(syncDetail.lastSyncAt)}:
          {#if syncDetail.lastSyncError != null}
            <span class="error">failed: {syncDetail.lastSyncError}</span>
          {:else if syncDetail.lastSyncAt != null}
            ok
          {/if}
        </dd>
        <dt>last commit</dt>
        <dd>{ago(syncDetail.lastCommitAt)}</dd>
        <dt>unpushed commits</dt>
        <dd>
          {syncDetail.commitsAhead}
          {#if syncDetail.commitsBehind > 0}
            ({syncDetail.commitsBehind} unmerged from remote)
          {/if}
        </dd>
        <dt>uncommitted changes</dt>
        <dd>
          {#if syncDetail.dirtyFiles.length === 0}
            none
          {:else}
            {syncDetail.dirtyFiles.length} file{syncDetail.dirtyFiles.length ===
            1
              ? ""
              : "s"}
            <ul class="files">
              {#each syncDetail.dirtyFiles.slice(0, 10) as file}
                <li class="mono">{file}</li>
              {/each}
              {#if syncDetail.dirtyFiles.length > 10}
                <li>…and {syncDetail.dirtyFiles.length - 10} more</li>
              {/if}
            </ul>
          {/if}
        </dd>
      </dl>
    {/if}
    <button onclick={() => requestSync()}>sync now</button>
  </div>
</div>

<style>
  .top {
    padding: 8px;
    padding-top: var(--topbar-height);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  label {
    display: flex;
    flex-direction: column;
  }
  .status {
    font-weight: bold;
  }
  .status-synced {
    color: var(--text-string, green);
  }
  .status-syncing {
    opacity: 0.8;
  }
  .status-unsynced {
    color: orange;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 16px;
  }
  dt {
    opacity: 0.7;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: monospace;
  }
  .error {
    color: red;
  }
  ul.files {
    margin: 4px 0 0;
    padding-left: 1.2em;
  }
  button {
    background: var(--back-1);
    font-size: var(--font-size);
    padding: 8px;
    border-radius: 8px;
    width: 100%;
  }
  input {
    color: var(--text);
    border: none;
    background: var(--back-1);
    font-size: var(--font-size);
    padding: 8px;
    border-radius: 8px;
  }
  input:focus {
    background: var(--back-2);
  }
  input:active {
    background: var(--back-3);
  }
</style>
