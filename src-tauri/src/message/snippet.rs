use std::collections::HashMap;
use std::path::Path;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use brot_searcher::SearcherId;
use brot_typst::snippet::SnippetEval;

use crate::message::action::PartialAction;
use crate::message::palette_action::PaletteAction;
use crate::state::AppState;

#[derive(Serialize, Deserialize, TS, Clone, Copy, Debug)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum SnippetUsage {
    Insert,
    New,
}

/// per-context last-used timestamps, persisted beside settings.json
#[derive(Serialize, Deserialize, Default)]
struct SnippetUsageFile {
    #[serde(default)]
    insert: HashMap<String, u64>,
    #[serde(default)]
    new: HashMap<String, u64>,
}

impl SnippetUsageFile {
    fn map(&mut self, usage: SnippetUsage) -> &mut HashMap<String, u64> {
        match usage {
            SnippetUsage::Insert => &mut self.insert,
            SnippetUsage::New => &mut self.new,
        }
    }
}

fn read_usage_file(config_path: &Path) -> SnippetUsageFile {
    std::fs::read_to_string(config_path.join("snippet_usage.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

// write to temp first to make it atomic
fn write_usage_file(config_path: &Path, usage: &SnippetUsageFile) -> Result<()> {
    let tmp = config_path.join(format!(".snippet_usage.json.tmp.{}", std::process::id()));
    std::fs::write(&tmp, serde_json::to_string(usage)?)?;
    std::fs::rename(&tmp, config_path.join("snippet_usage.json"))?;
    Ok(())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

pub async fn mark_snippet_used(state: &AppState, path: String, usage: SnippetUsage) -> Result<()> {
    let mut file = read_usage_file(&state.config_path);
    file.map(usage).insert(path, now_ms());
    // drop entries whose notes are no longer snippets
    let derived = state.file_manager.derived().await?;
    let snippets = derived.snippets();
    file.insert.retain(|path, _| snippets.contains_key(path));
    file.new.retain(|path, _| snippets.contains_key(path));
    write_usage_file(&state.config_path, &file)
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInfo {
    pub path: String,
    pub title: String,
    pub keyword: Option<String>,
    /// ArgTypesMap names or $-prefixed special args, in call order
    pub arg_names: Vec<String>,
}

pub async fn get_snippets(state: &AppState) -> Result<Vec<SnippetInfo>> {
    let derived = state.file_manager.derived().await?;
    let mut snippets: Vec<SnippetInfo> = derived
        .snippets()
        .iter()
        .map(|(path, note)| SnippetInfo {
            path: path.clone(),
            title: note.title.clone(),
            keyword: note.keyword.clone(),
            arg_names: note.arg_names.clone(),
        })
        .collect();
    snippets.sort_by(|a, b| a.title.cmp(&b.title));
    Ok(snippets)
}

/// a fuzzy searcher over snippet titles, searched and deleted through
/// the regular palette messages; most recently used (in the given
/// context) first, so recency tiebreaks equal fuzzy scores
pub async fn create_snippet_palette(state: &AppState, usage: SnippetUsage) -> Result<SearcherId> {
    let mut usage_file = read_usage_file(&state.config_path);
    let last_used = usage_file.map(usage);
    let mut snippets = get_snippets(state).await?;
    snippets.sort_by_key(|snippet| {
        std::cmp::Reverse(last_used.get(&snippet.path).copied().unwrap_or(0))
    });
    let actions: Vec<PaletteAction> = snippets
        .into_iter()
        .map(|snippet| PaletteAction {
            title: snippet.title,
            path: Some(snippet.path.clone()),
            icon: Some("scissor".to_owned()),
            shortcut: snippet.keyword,
            indent: false,
            action: PartialAction {
                key: "snippetPath".to_owned(),
                args: vec![snippet.path],
            },
        })
        .collect();
    let mut palettes = state.palettes.write().await;
    Ok(palettes.new_searcher(&actions))
}

/// args are JSON-encoded typst values, positional; title_args resolve
/// the lazy title generator when present
pub async fn evaluate_snippet(
    state: &AppState,
    path: String,
    args: Vec<String>,
    title_args: Option<Vec<String>>,
) -> Result<SnippetEval> {
    let content = state
        .file_manager
        .read(&path)
        .await?
        .context("snippet note not found")?;
    tokio::task::spawn_blocking(move || {
        brot_typst::snippet::evaluate_snippet(&content, &args, title_args.as_deref())
    })
    .await?
}
