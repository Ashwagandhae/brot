use anyhow::{Context, Result};
pub use brot_git::history::HistoryEntry;
use brot_location::NamedLocation;

use crate::state::AppState;

pub async fn note_history(state: &AppState, path: String) -> Result<Vec<HistoryEntry>> {
    let repo_path = state.git.repo_path().context("no notes repo")?;
    let current_location = crate::device_location::current_location(&state.handle).await;
    let named_locations: Vec<NamedLocation> = state
        .file_manager
        .derived()
        .await?
        .locations()
        .values()
        .cloned()
        .collect();
    tokio::task::spawn_blocking(move || {
        brot_git::history::note_history(&repo_path, path, current_location, &named_locations)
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
        brot_git::history::note_at_commit(&repo_path, &path, &commit_id)
    })
    .await?
}
