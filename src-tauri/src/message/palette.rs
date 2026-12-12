use std::collections::HashMap;
use std::ops::Range;
use std::sync::atomic::Ordering;

use anyhow::Result;
use brot_grep::{ContentSearcher, Query};

use crate::message::action::PartialAction;
use crate::message::palette_action::{Matched, PaletteAction, get_palette_actions};
use brot_searcher::SearcherId;

use crate::message::action::PartialActionFilter;
use crate::state::AppState;

/// characters of context shown around a content match
const CONTEXT_AROUND: usize = 24;
/// how many fuzzy title matches are considered for content search
const CONTENT_SEARCH_FILES: u32 = 10_000;

pub async fn create_palette(
    state: &AppState,
    palette_key: String,
    filters: Vec<PartialActionFilter>,
) -> Result<SearcherId> {
    let notes_dir = state.file_manager.dir_path();
    let actions = get_palette_actions(
        &*state.file_manager.derived().await?,
        notes_dir.as_deref(),
        &palette_key,
        filters,
    )
    .await?;
    let mut palettes = state.palettes.write().await;
    Ok(palettes.new_searcher(&actions))
}

pub async fn search_palette(
    state: &AppState,
    id: SearcherId,
    search: String,
    range: Range<u32>,
) -> Result<Option<Vec<Matched<PaletteAction>>>> {
    // text after the first "/" searches file contents
    let (title_query, content_query) = match search.split_once('/') {
        Some((title, content)) => (
            title.to_owned(),
            (!content.is_empty()).then(|| content.to_owned()),
        ),
        None => (search.clone(), None),
    };
    let Some(content_query) = content_query else {
        let palettes = state.palettes.read().await;
        return Ok(palettes.search(id, &title_query, range).await?);
    };
    let title_query = title_query.as_str();
    let matched = {
        let palettes = state.palettes.read().await;
        palettes
            .search(id, title_query, 0..CONTENT_SEARCH_FILES)
            .await?
    };
    let Some(matched) = matched else {
        return Ok(None);
    };

    let files: Vec<(String, std::path::PathBuf)> = match state.file_manager.dir_path() {
        Some(dir) => {
            let derived = state.file_manager.derived().await?;
            derived
                .paths()
                .iter()
                .map(|path| (path.clone(), dir.join(path)))
                .collect()
        }
        None => Vec::new(),
    };
    let content_search = state.content_search.clone();
    let dirty = state.content_search_dirty.clone();

    let result = tokio::task::spawn_blocking(move || {
        let mut guard = content_search.lock().unwrap();
        if guard.is_none() || dirty.swap(false, Ordering::Relaxed) {
            *guard = Some(ContentSearcher::new(&files));
        }
        let searcher = guard.as_mut().unwrap();
        let hits = match searcher.search(&Query::literal(content_query)) {
            Ok(hits) => hits,
            Err(_) => return Vec::new(),
        };

        let mut by_file: HashMap<&str, Vec<usize>> = HashMap::new();
        for (index, hit) in hits.iter().enumerate() {
            by_file.entry(searcher.name(hit)).or_default().push(index);
        }

        // file rows in fuzzy order, each followed by its match rows
        let mut rows = Vec::new();
        for file_row in matched {
            let Some(path) = file_row.payload.path.clone() else {
                continue;
            };
            let Some(hit_indices) = by_file.get(path.as_str()) else {
                continue;
            };
            let hit_rows: Vec<Matched<PaletteAction>> = hit_indices
                .iter()
                .map(|&index| {
                    let hit = &hits[index];
                    let (snippet, match_range) = searcher.context(hit, CONTEXT_AROUND);
                    let (from, to) = searcher.utf16_range(hit);
                    // the file row's goto, but selecting the match
                    let external = (file_row.payload.action.key == "goto")
                        .then(|| file_row.payload.action.args.first().cloned())
                        .flatten()
                        .unwrap_or_else(|| "false".to_owned());
                    Matched {
                        indices: match_range.map(|i| i as u32).collect(),
                        payload: PaletteAction {
                            title: snippet,
                            path: None,
                            icon: Some("selection".to_owned()),
                            shortcut: None,
                            indent: true,
                            action: PartialAction {
                                key: "goto".to_owned(),
                                args: vec![
                                    external,
                                    format!("note:{path}"),
                                    format!("{from}:{to}"),
                                ],
                            },
                        },
                    }
                })
                .collect();
            rows.push(file_row);
            rows.extend(hit_rows);
        }
        rows
    })
    .await?;

    let start = (range.start as usize).min(result.len());
    let end = (range.end as usize).min(result.len());
    Ok(Some(result[start..end].to_vec()))
}

pub async fn delete_palette(state: &AppState, id: SearcherId) {
    let mut palettes = state.palettes.write().await;
    palettes.delete_searcher(id);
}
