use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use git2::{
    Cred, FetchOptions, FileFavor, MergeOptions, PushOptions, Remote, RemoteCallbacks, Repository,
    Signature,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;
use ts_rs::TS;

use crate::message::settings::Settings;

/// how long the user must be idle after the last save before a commit
const IDLE_COMMIT: Duration = Duration::from_secs(30);
/// commit at the latest this long after continuous editing started
const TYPING_COMMIT: Duration = Duration::from_secs(60);
/// periodic sync interval while the app is open
const SYNC_INTERVAL: Duration = Duration::from_secs(120);

const DEFAULT_BRANCH: &str = "main";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum SyncStatus {
    Synced,
    Unsynced,
    Syncing,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SyncDetail {
    pub status: SyncStatus,
    pub configured: bool,
    pub remote_url: Option<String>,
    pub repo_initialized: bool,
    pub branch: Option<String>,
    pub dirty_files: Vec<String>,
    pub commits_ahead: u32,
    pub commits_behind: u32,
    /// unix millis of the latest local commit
    #[ts(type = "number | null")]
    pub last_commit_at: Option<u64>,
    /// unix millis of the last completed sync attempt
    #[ts(type = "number | null")]
    pub last_sync_at: Option<u64>,
    /// why the last sync attempt failed, if it did
    pub last_sync_error: Option<String>,
}

#[derive(Debug, Clone)]
struct LastSync {
    at_ms: u64,
    error: Option<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
struct GitConfig {
    url: String,
    username: Option<String>,
    token: Option<String>,
}

impl GitConfig {
    fn from_settings(settings: &Settings) -> Option<Self> {
        Some(Self {
            url: settings.git_url.clone().filter(|url| !url.is_empty())?,
            username: settings.git_username.clone().filter(|u| !u.is_empty()),
            token: settings.git_token.clone().filter(|t| !t.is_empty()),
        })
    }
}

struct Timers {
    idle_deadline: Option<Instant>,
    editing_since: Option<Instant>,
}

pub struct GitManager {
    inner: Arc<Inner>,
}

struct Inner {
    repo_path: Option<PathBuf>,
    config: Mutex<Option<GitConfig>>,
    status: Mutex<SyncStatus>,
    timers: Mutex<Timers>,
    last_sync: Mutex<Option<LastSync>>,
    /// the device's last reported position, recorded as trailers on
    /// every commit
    location: Mutex<Option<(f64, f64)>>,
    /// serializes all git operations
    op_lock: Mutex<()>,
    handle: AppHandle,
}

impl GitManager {
    pub fn new(handle: AppHandle, repo_path: Option<PathBuf>, settings: &Settings) -> Self {
        install_ca_bundle(&handle);
        Self {
            inner: Arc::new(Inner {
                repo_path,
                config: Mutex::new(GitConfig::from_settings(settings)),
                status: Mutex::new(SyncStatus::Synced),
                timers: Mutex::new(Timers {
                    idle_deadline: None,
                    editing_since: None,
                }),
                last_sync: Mutex::new(None),
                location: Mutex::new(None),
                op_lock: Mutex::new(()),
                handle,
            }),
        }
    }

    pub async fn update_settings(&self, settings: &Settings) {
        *self.inner.config.lock().await = GitConfig::from_settings(settings);
    }

    pub async fn status(&self) -> SyncStatus {
        *self.inner.status.lock().await
    }

    pub async fn detail(&self) -> SyncDetail {
        let inner = &self.inner;
        let config = inner.config.lock().await.clone();
        let last_sync = inner.last_sync.lock().await.clone();
        let mut detail = SyncDetail {
            status: *inner.status.lock().await,
            configured: config.is_some() && inner.repo_path.is_some(),
            remote_url: config.map(|c| c.url),
            repo_initialized: false,
            branch: None,
            dirty_files: Vec::new(),
            commits_ahead: 0,
            commits_behind: 0,
            last_commit_at: None,
            last_sync_at: last_sync.as_ref().map(|l| l.at_ms),
            last_sync_error: last_sync.and_then(|l| l.error),
        };
        if let Some(path) = inner.repo_path.clone() {
            let fallback = detail.clone();
            detail = tokio::task::spawn_blocking(move || {
                if let Err(e) = inspect_repo(&path, &mut detail) {
                    eprintln!("git inspect failed: {e:?}");
                }
                detail
            })
            .await
            .unwrap_or(fallback);
        }
        detail
    }

    /// called after every note write
    pub async fn note_written(&self) {
        let inner = &self.inner;
        {
            let mut timers = inner.timers.lock().await;
            let now = Instant::now();
            timers.idle_deadline = Some(now + IDLE_COMMIT);
            timers.editing_since.get_or_insert(now);
        }
        inner.set_status(SyncStatus::Unsynced).await;
    }

    /// spawns the background worker
    pub fn spawn_worker(&self) {
        let inner = self.inner.clone();
        tauri::async_runtime::spawn(async move {
            // sync on app start
            Inner::sync_task(inner.clone()).await;

            let mut last_sync = Instant::now();
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let now = Instant::now();

                let commit_due = {
                    let timers = inner.timers.lock().await;
                    let idle = timers.idle_deadline.is_some_and(|d| now >= d);
                    let typing = timers
                        .editing_since
                        .is_some_and(|t| now >= t + TYPING_COMMIT);
                    idle || typing
                };
                if commit_due {
                    Inner::commit_task(inner.clone()).await;
                }

                if now >= last_sync + SYNC_INTERVAL {
                    last_sync = now;
                    Inner::sync_task(inner.clone()).await;
                }
            }
        });
    }

    pub fn repo_path(&self) -> Option<PathBuf> {
        self.inner.repo_path.clone()
    }

    pub fn request_sync(&self) {
        let inner = self.inner.clone();
        tauri::async_runtime::spawn(async move {
            Inner::sync_task(inner).await;
        });
    }

    pub fn request_commit(&self) {
        let inner = self.inner.clone();
        tauri::async_runtime::spawn(async move {
            Inner::commit_task(inner).await;
        });
    }

    pub async fn set_location(&self, lat: f64, lon: f64) {
        *self.inner.location.lock().await = Some((lat, lon));
    }

    pub async fn location(&self) -> Option<(f64, f64)> {
        *self.inner.location.lock().await
    }

    pub async fn pause_commits(&self) -> CommitPause<'_> {
        CommitPause {
            _guard: self.inner.op_lock.lock().await,
        }
    }

    pub async fn commit_renamed(&self, from: &str, to: &str, pause: CommitPause<'_>) {
        let message = format!("brot\n\nRenamed-From: {from}\nRenamed-To: {to}\n");
        Inner::commit_locked(&self.inner, message).await;
        drop(pause);
    }
}

pub struct CommitPause<'a> {
    _guard: tokio::sync::MutexGuard<'a, ()>,
}

impl Inner {
    async fn set_status(&self, status: SyncStatus) {
        let mut lock = self.status.lock().await;
        if *lock != status {
            *lock = status;
            let _ = self.handle.emit("git-status", status);
        }
    }

    async fn clear_timers(&self) {
        let mut timers = self.timers.lock().await;
        timers.idle_deadline = None;
        timers.editing_since = None;
    }

    async fn commit_task(inner: Arc<Inner>) {
        Self::commit_task_message(inner, "brot".to_owned()).await;
    }

    async fn commit_task_message(inner: Arc<Inner>, message: String) {
        let _guard = inner.op_lock.lock().await;
        Self::commit_locked(&inner, message).await;
    }

    /// the caller must hold op_lock
    async fn commit_locked(inner: &Arc<Inner>, message: String) {
        let message = with_geo_trailers(message, *inner.location.lock().await);
        let Some((path, config)) = inner.setup_async().await else {
            inner.clear_timers().await;
            return;
        };
        inner.clear_timers().await;
        let result = tokio::task::spawn_blocking(move || -> Result<SyncStatus> {
            let repo = ensure_repo(&path, &config)?;
            commit_all(&repo, &message)?;
            repo_status(&repo)
        })
        .await;
        match result {
            Ok(Ok(status)) => inner.set_status(status).await,
            Ok(Err(e)) => eprintln!("git commit failed: {e:?}"),
            Err(e) => eprintln!("git commit task failed: {e:?}"),
        }
    }

    async fn sync_task(inner: Arc<Inner>) {
        let Some((path, config)) = inner.setup_async().await else {
            return;
        };
        let _guard = inner.op_lock.lock().await;
        inner.clear_timers().await;
        inner.set_status(SyncStatus::Syncing).await;
        let message = with_geo_trailers("brot".to_owned(), *inner.location.lock().await);
        let result = tokio::task::spawn_blocking(move || -> Result<(SyncStatus, bool)> {
            let repo = ensure_repo(&path, &config)?;
            commit_all(&repo, &message)?;
            let pulled_changes = pull_union(&repo, &config)?;
            push(&repo, &config)?;
            Ok((repo_status(&repo)?, pulled_changes))
        })
        .await;
        match result {
            Ok(Ok((status, pulled_changes))) => {
                inner.record_sync(None).await;
                inner.set_status(status).await;
                if pulled_changes {
                    let _ = inner.handle.emit("git-files-changed", ());
                }
            }
            Ok(Err(e)) => {
                eprintln!("git sync failed: {e:?}");
                inner.record_sync(Some(format!("{e:#}"))).await;
                inner.set_status(SyncStatus::Unsynced).await;
            }
            Err(e) => {
                eprintln!("git sync task failed: {e:?}");
                inner.record_sync(Some(format!("{e:#}"))).await;
                inner.set_status(SyncStatus::Unsynced).await;
            }
        }
    }

    async fn record_sync(&self, error: Option<String>) {
        *self.last_sync.lock().await = Some(LastSync {
            at_ms: now_ms(),
            error,
        });
    }

    async fn setup_async(&self) -> Option<(PathBuf, GitConfig)> {
        let path = self.repo_path.clone()?;
        let config = self.config.lock().await.clone()?;
        Some((path, config))
    }
}

/// Android has no CA store at the paths openssl checks, so TLS
/// certificates don't validate.
/// To fix, install Mozilla roots and tell libgit2 to use them.
#[cfg(target_os = "android")]
fn install_ca_bundle(_handle: &AppHandle) {
    use foreign_types::ForeignType;
    let result = (|| -> Result<()> {
        // openssl is built for android with no-stdio, so file
        // based loading doesn't work, so we load certificates
        // in-memory
        let certs = openssl::x509::X509::stack_from_pem(include_bytes!("../certs/cacert.pem"))?;
        unsafe {
            libgit2_sys::git_libgit2_init();
            for cert in &certs {
                let rc = libgit2_sys::git_libgit2_opts(
                    libgit2_sys::GIT_OPT_ADD_SSL_X509_CERT as std::os::raw::c_int,
                    cert.as_ptr(),
                );
                if rc != 0 {
                    return Err(anyhow!("failed to add ca certificate ({rc})"));
                }
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("failed to install ca bundle: {e:?}");
    }
}

#[cfg(not(target_os = "android"))]
fn install_ca_bundle(_handle: &AppHandle) {}

fn callbacks(config: &GitConfig) -> RemoteCallbacks<'_> {
    let mut callbacks = RemoteCallbacks::new();
    let username = config.username.clone();
    let token = config.token.clone();
    callbacks.credentials(move |_url, username_from_url, _allowed| {
        let user = username
            .as_deref()
            .or(username_from_url)
            .unwrap_or("git")
            .to_owned();
        match &token {
            Some(token) => Cred::userpass_plaintext(&user, token),
            None => Cred::default(),
        }
    });
    callbacks
}

fn signature() -> Result<Signature<'static>> {
    Ok(Signature::now("brot", "brot@localhost")?)
}

fn ensure_repo(path: &PathBuf, config: &GitConfig) -> Result<Repository> {
    std::fs::create_dir_all(path)?;
    let repo = match Repository::open(path) {
        Ok(repo) => repo,
        Err(_) => Repository::init(path)?,
    };
    match repo.find_remote("origin") {
        Ok(remote) => {
            if remote.url() != Some(config.url.as_str()) {
                repo.remote_set_url("origin", &config.url)?;
            }
        }
        Err(_) => {
            repo.remote("origin", &config.url)?;
        }
    }
    Ok(repo)
}

fn branch_name(repo: &Repository) -> String {
    repo.head()
        .ok()
        .and_then(|head| head.shorthand().map(|s| s.to_owned()))
        .unwrap_or_else(|| DEFAULT_BRANCH.to_owned())
}

fn is_dirty(repo: &Repository) -> Result<bool> {
    let mut options = git2::StatusOptions::new();
    options.include_untracked(true);
    Ok(!repo.statuses(Some(&mut options))?.is_empty())
}

/// appends the device position as a Geo-Lat/Geo-Lon trailer block
fn with_geo_trailers(message: String, location: Option<(f64, f64)>) -> String {
    let Some((lat, lon)) = location else {
        return message;
    };
    let mut out = message;
    if !out.ends_with('\n') {
        out.push('\n');
    }
    if !out.contains("\n\n") {
        // no trailer block yet: start one
        out.push('\n');
    }
    out.push_str(&format!("Geo-Lat: {lat}\nGeo-Lon: {lon}\n"));
    out
}

fn commit_all(repo: &Repository, message: &str) -> Result<()> {
    if !is_dirty(repo)? {
        return Ok(());
    }
    let mut index = repo.index()?;
    index.add_all(["*"].iter(), git2::IndexAddOption::DEFAULT, None)?;
    index.write()?;
    let tree_id = index.write_tree()?;
    let tree = repo.find_tree(tree_id)?;
    let sig = signature()?;
    let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
    // never create a commit that doesn't change anything
    match &parent {
        Some(parent) if parent.tree_id() == tree_id => return Ok(()),
        None if tree.len() == 0 => return Ok(()),
        _ => {}
    }
    let parents: Vec<_> = parent.iter().collect();
    let branch = branch_name(repo);
    repo.commit(
        Some(&format!("refs/heads/{branch}")),
        &sig,
        &sig,
        message,
        &tree,
        &parents,
    )?;
    if repo.head().is_err() {
        repo.set_head(&format!("refs/heads/{branch}"))?;
    }
    Ok(())
}

/// returns whether the working tree changed
fn pull_union(repo: &Repository, config: &GitConfig) -> Result<bool> {
    let branch = branch_name(repo);
    let mut remote = repo.find_remote("origin")?;
    fetch(&mut remote, &branch, config)?;

    let Ok(remote_ref) = repo.find_reference(&format!("refs/remotes/origin/{branch}")) else {
        // nothing on the remote yet
        return Ok(false);
    };
    let remote_oid = remote_ref.target().context("remote branch has no target")?;
    let annotated = repo.find_annotated_commit(remote_oid)?;
    let (analysis, _) = repo.merge_analysis(&[&annotated])?;

    if analysis.is_up_to_date() {
        return Ok(false);
    }

    if analysis.is_unborn() || analysis.is_fast_forward() {
        let mut checkout = git2::build::CheckoutBuilder::new();
        checkout.force();
        let refname = format!("refs/heads/{branch}");
        match repo.find_reference(&refname) {
            Ok(mut reference) => {
                reference.set_target(remote_oid, "brot: fast-forward")?;
            }
            Err(_) => {
                repo.reference(&refname, remote_oid, true, "brot: fast-forward")?;
            }
        }
        repo.set_head(&refname)?;
        repo.checkout_head(Some(&mut checkout))?;
        return Ok(true);
    }

    // normal merge: union-merge file contents
    let mut merge_options = MergeOptions::new();
    merge_options.file_favor(FileFavor::Union);
    let mut checkout = git2::build::CheckoutBuilder::new();
    checkout.allow_conflicts(true).conflict_style_merge(true);
    repo.merge(&[&annotated], Some(&mut merge_options), Some(&mut checkout))?;

    // anything left is resolved by taking our side
    let mut index = repo.index()?;
    if index.has_conflicts() {
        let conflicts: Vec<_> = index.conflicts()?.collect::<Result<Vec<_>, _>>()?;
        for conflict in conflicts {
            let entry = conflict.our.or(conflict.ancestor);
            if let Some(entry) = entry {
                index.add(&entry)?;
            } else if let Some(their) = conflict.their {
                index.add(&their)?;
            }
        }
        index.write()?;
    }

    let tree_id = index.write_tree_to(repo)?;
    let tree = repo.find_tree(tree_id)?;
    let sig = signature()?;
    let head_commit = repo.head()?.peel_to_commit()?;
    let remote_commit = repo.find_commit(remote_oid)?;
    let branch_ref = format!("refs/heads/{branch}");
    if tree_id == remote_commit.tree_id() {
        repo.reference(&branch_ref, remote_oid, true, "brot: adopt remote")?;
        repo.set_head(&branch_ref)?;
    } else {
        repo.commit(
            Some(&branch_ref),
            &sig,
            &sig,
            "brot: merge",
            &tree,
            &[&head_commit, &remote_commit],
        )?;
    }
    repo.cleanup_state()?;
    // put the merged tree into the working directory
    let mut checkout = git2::build::CheckoutBuilder::new();
    checkout.force();
    repo.checkout_head(Some(&mut checkout))?;
    Ok(true)
}

fn fetch(remote: &mut Remote, branch: &str, config: &GitConfig) -> Result<()> {
    let mut options = FetchOptions::new();
    options.remote_callbacks(callbacks(config));
    let refspec = format!("+refs/heads/{branch}:refs/remotes/origin/{branch}");
    match remote.fetch(&[&refspec], Some(&mut options), None) {
        Ok(()) => Ok(()),
        Err(e) if e.code() == git2::ErrorCode::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn push(repo: &Repository, config: &GitConfig) -> Result<()> {
    if repo.head().is_err() {
        return Ok(());
    }
    let branch = branch_name(repo);
    if let Ok(remote_ref) = repo.find_reference(&format!("refs/remotes/origin/{branch}")) {
        if remote_ref.target() == repo.head()?.target() {
            return Ok(());
        }
    }
    let mut remote = repo.find_remote("origin")?;
    let mut options = PushOptions::new();
    options.remote_callbacks(callbacks(config));
    remote
        .push(
            &[&format!("refs/heads/{branch}:refs/heads/{branch}")],
            Some(&mut options),
        )
        .map_err(|e| anyhow!("push failed: {e}"))?;
    Ok(())
}

fn inspect_repo(path: &PathBuf, detail: &mut SyncDetail) -> Result<()> {
    let repo = Repository::open(path)?;
    detail.repo_initialized = true;
    let branch = branch_name(&repo);
    detail.branch = Some(branch.clone());

    let mut options = git2::StatusOptions::new();
    options.include_untracked(true);
    detail.dirty_files = repo
        .statuses(Some(&mut options))?
        .iter()
        .filter_map(|entry| entry.path().map(str::to_owned))
        .collect();

    let Ok(head) = repo.head() else {
        return Ok(());
    };
    if let Ok(commit) = head.peel_to_commit() {
        detail.last_commit_at = Some(commit.time().seconds().max(0) as u64 * 1000);
    }
    let Some(local_oid) = head.target() else {
        return Ok(());
    };
    match repo
        .find_reference(&format!("refs/remotes/origin/{branch}"))
        .ok()
        .and_then(|r| r.target())
    {
        Some(remote_oid) => {
            let (ahead, behind) = repo.graph_ahead_behind(local_oid, remote_oid)?;
            detail.commits_ahead = ahead as u32;
            detail.commits_behind = behind as u32;
        }
        None => {
            // nothing on the remote yet: every local commit is unpushed
            let mut walk = repo.revwalk()?;
            walk.push(local_oid)?;
            detail.commits_ahead = walk.take(1000).count() as u32;
        }
    }
    Ok(())
}

fn repo_status(repo: &Repository) -> Result<SyncStatus> {
    if is_dirty(repo)? {
        return Ok(SyncStatus::Unsynced);
    }
    let branch = branch_name(repo);
    let head = match repo.head() {
        Ok(head) => head,
        Err(_) => return Ok(SyncStatus::Synced),
    };
    let Ok(remote_ref) = repo.find_reference(&format!("refs/remotes/origin/{branch}")) else {
        return Ok(SyncStatus::Unsynced);
    };
    if head.target() == remote_ref.target() {
        Ok(SyncStatus::Synced)
    } else {
        Ok(SyncStatus::Unsynced)
    }
}
