use std::path::Path;

use anyhow::{Context, Result};
use git2::{Oid, Repository};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::state::AppState;

#[derive(Serialize, Deserialize, TS, Clone)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub commit_id: String,
    #[ts(type = "number")]
    pub time_ms: u64,
    pub summary: String,
    pub added: String,
    pub removed: String,
}

pub async fn note_history(state: &AppState, path: String) -> Result<Vec<HistoryEntry>> {
    let repo_path = state.git.repo_path().context("no notes repo")?;
    tokio::task::spawn_blocking(move || {
        let repo = Repository::open(&repo_path)?;
        let mut walk = repo.revwalk()?;
        walk.push_head()?;
        walk.set_sorting(git2::Sort::TIME)?;
        let file_path = Path::new(&path);
        let mut entries = Vec::new();
        for oid in walk {
            let oid = oid?;
            let commit = repo.find_commit(oid)?;
            let blob_id = commit
                .tree()?
                .get_path(file_path)
                .ok()
                .map(|entry| entry.id());
            let parent_blob_id = match commit.parent(0) {
                Ok(parent) => parent.tree()?.get_path(file_path).ok().map(|e| e.id()),
                Err(_) => None,
            };
            if blob_id.is_none() || blob_id == parent_blob_id {
                continue;
            }
            let old_blob = parent_blob_id.and_then(|id| repo.find_blob(id).ok());
            let new_blob = blob_id.and_then(|id| repo.find_blob(id).ok());
            let mut added = String::new();
            let mut removed = String::new();
            repo.diff_blobs(
                old_blob.as_ref(),
                None,
                new_blob.as_ref(),
                None,
                None,
                None,
                None,
                None,
                Some(&mut |_delta, _hunk, line: git2::DiffLine| {
                    let text = String::from_utf8_lossy(line.content());
                    match line.origin() {
                        '+' => added.push_str(&text),
                        '-' => removed.push_str(&text),
                        _ => {}
                    }
                    true
                }),
            )?;
            entries.push(HistoryEntry {
                commit_id: oid.to_string(),
                time_ms: commit.time().seconds().max(0) as u64 * 1000,
                summary: commit.summary().unwrap_or("").to_owned(),
                added,
                removed,
            });
        }
        Ok(entries)
    })
    .await?
}

pub async fn note_at_commit(
    state: &AppState,
    path: String,
    commit_id: String,
) -> Result<Option<String>> {
    let repo_path = state.git.repo_path().context("no notes repo")?;
    tokio::task::spawn_blocking(move || {
        let repo = Repository::open(&repo_path)?;
        let commit = repo.find_commit(Oid::from_str(&commit_id)?)?;
        let Ok(entry) = commit.tree()?.get_path(Path::new(&path)) else {
            return Ok(None);
        };
        let blob = repo.find_blob(entry.id())?;
        Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
    })
    .await?
}
