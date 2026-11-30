use std::path::Path;

use anyhow::Result;
use brot_location::{NamedLocation, location_name};
use git2::{Oid, Repository};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Serialize, Deserialize, TS, Clone)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub commit_id: String,
    pub path: String,
    #[ts(type = "number")]
    pub time_ms: u64,
    pub summary: String,
    pub added: String,
    pub removed: String,
    pub location: Option<String>,
}

fn geo_trailers(commit: &git2::Commit) -> Option<(f64, f64)> {
    let trailers = git2::message_trailers_strs(commit.message()?).ok()?;
    let mut lat = None;
    let mut lon = None;
    for (key, value) in trailers.iter() {
        match key {
            "Geo-Lat" => lat = value.parse().ok(),
            "Geo-Lon" => lon = value.parse().ok(),
            _ => {}
        }
    }
    Some((lat?, lon?))
}

fn rename_from(commit: &git2::Commit, tracked: &str) -> Option<String> {
    let trailers = git2::message_trailers_strs(commit.message()?).ok()?;
    let mut from = None;
    let mut to = None;
    for (key, value) in trailers.iter() {
        match key {
            "Renamed-From" => from = Some(value.to_owned()),
            "Renamed-To" => to = Some(value.to_owned()),
            _ => {}
        }
    }
    if to.as_deref() == Some(tracked) {
        from
    } else {
        None
    }
}

/// blocking walk of the repo for the commits that modified `path`,
/// following rename trailers
pub fn note_history(
    repo_path: &Path,
    path: String,
    current_location: Option<(f64, f64)>,
    named_locations: &[NamedLocation],
) -> Result<Vec<HistoryEntry>> {
    {
        let repo = Repository::open(repo_path)?;
        let mut walk = repo.revwalk()?;
        walk.push_head()?;
        walk.set_sorting(git2::Sort::TIME)?;
        let mut tracked = path;
        let mut entries = Vec::new();
        for oid in walk {
            let oid = oid?;
            let commit = repo.find_commit(oid)?;
            let renamed_from = rename_from(&commit, &tracked);
            let parent_path = renamed_from.as_deref().unwrap_or(&tracked);
            let blob_id = commit
                .tree()?
                .get_path(Path::new(&tracked))
                .ok()
                .map(|entry| entry.id());
            let parent_blob_id = match commit.parent(0) {
                Ok(parent) => parent
                    .tree()?
                    .get_path(Path::new(parent_path))
                    .ok()
                    .map(|e| e.id()),
                Err(_) => None,
            };
            if blob_id.is_some() && blob_id != parent_blob_id {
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
                    path: tracked.clone(),
                    time_ms: commit.time().seconds().max(0) as u64 * 1000,
                    summary: commit.summary().unwrap_or("").to_owned(),
                    added,
                    removed,
                    location: geo_trailers(&commit)
                        .map(|coords| location_name(coords, current_location, &named_locations)),
                });
            }
            if let Some(from) = renamed_from {
                tracked = from;
            }
        }
        Ok(entries)
    }
}

/// blocking read of `path`'s content at `commit_id`
pub fn note_at_commit(repo_path: &Path, path: &str, commit_id: &str) -> Result<Option<String>> {
    let repo = Repository::open(repo_path)?;
    let commit = repo.find_commit(Oid::from_str(commit_id)?)?;
    let Ok(entry) = commit.tree()?.get_path(Path::new(path)) else {
        return Ok(None);
    };
    let blob = repo.find_blob(entry.id())?;
    Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
}
