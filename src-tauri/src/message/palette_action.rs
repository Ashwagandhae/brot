use std::collections::HashMap;

use anyhow::{Context, Result};
use futures::future::join_all;
use serde::{Deserialize, Serialize};

use ts_rs::TS;

use crate::message::{
    action::{PartialAction, PartialActionFilter, PartialActionGenerator},
    file_derived::FileDerived,
    title::path_to_title,
};

pub use brot_searcher::Matched;

#[derive(Serialize, Deserialize, TS, Clone)]
#[ts(export)]
pub struct PaletteAction {
    pub title: String,
    pub path: Option<String>,
    pub icon: Option<String>,
    pub shortcut: Option<String>,
    pub action: PartialAction,
    /// an indented row, like a content match under its file's row
    #[serde(default)]
    pub indent: bool,
}

pub async fn get_palette_actions(
    file_derived: &FileDerived,
    notes_dir: Option<&std::path::Path>,
    palette_key: &str,
    filters: Vec<PartialActionFilter>,
) -> Result<Vec<PaletteAction>> {
    Ok(
        get_all_palette_actions(file_derived, notes_dir, palette_key)
            .await?
            .into_iter()
            .filter(|command| {
                filters
                    .iter()
                    .all(|filter| !filter.matches(&command.action))
            })
            .collect(),
    )
}

fn split_title_icon(title_with_icon: &str) -> (String, Option<String>) {
    if title_with_icon.starts_with("!") {
        let (icon, title) = title_with_icon
            .split_once(" ")
            .unwrap_or((&title_with_icon, ""));
        (
            title.to_owned(),
            Some(icon.chars().skip(1).collect::<String>()),
        )
    } else {
        (title_with_icon.to_owned(), None)
    }
}

async fn get_all_palette_actions(
    file_derived: &FileDerived,
    notes_dir: Option<&std::path::Path>,
    palette_key: &str,
) -> Result<Vec<PaletteAction>> {
    println!("before get all palette actions");
    let shortcut_map = file_derived
        .actions_config()
        .context("no actions")?
        .shortcuts
        .iter()
        .map(|(shortcut, action)| (action.clone(), shortcut.clone()))
        .collect();
    let palette_action_futures: anyhow::Result<_> = Ok(file_derived
        .actions_config()
        .context("no actions")?
        .palettes
        .get(palette_key)
        .ok_or_else(|| anyhow::anyhow!("invalid palette key"))?
        .iter()
        .map(|(title_with_icon, generator)| {
            let (title, icon) = split_title_icon(title_with_icon);
            generate_palette_actions(
                &file_derived,
                notes_dir,
                &shortcut_map,
                title,
                icon,
                generator.clone(),
            )
        })
        .collect::<Vec<_>>());

    let unflattened_palette_actions = join_all(palette_action_futures?)
        .await
        .into_iter()
        .collect::<Result<Vec<_>>>()?;
    println!("after get all palette actions");
    Ok(unflattened_palette_actions.into_iter().flatten().collect())
}

async fn generate_palette_actions(
    file_derived: &FileDerived,
    notes_dir: Option<&std::path::Path>,
    shortcut_map: &HashMap<PartialAction, String>,
    title: String,
    icon: Option<String>,
    generator: PartialActionGenerator,
) -> Result<Vec<PaletteAction>> {
    let note_placeholder = ["$note_locater", "$note_path"]
        .into_iter()
        .find(|placeholder| title.contains(placeholder));
    let palette_actions: Vec<_> = if let Some(placeholder) = note_placeholder {
        get_all_note_paths(file_derived, notes_dir)?
            .into_iter()
            .map(|path| {
                let title_replace = path_to_title(&path);
                let mut args = generator.args.clone();
                let index = args.iter().position(|a| a == placeholder);
                if let Some(index) = index {
                    args[index] = match placeholder {
                        "$note_locater" => format!("note:{}", path),
                        _ => path.clone(),
                    };
                }
                for arg in &mut args {
                    if arg == "$note_selection" {
                        *arg = "0:1".to_owned();
                    }
                }

                (
                    title.replace(placeholder, &title_replace),
                    icon.clone(),
                    PartialAction {
                        key: generator.key.clone(),
                        args,
                    },
                    Some(path),
                )
            })
            .collect()
    } else {
        vec![(
            title,
            icon,
            PartialAction {
                key: generator.key,
                args: generator.args,
            },
            None,
        )]
    };
    Ok(palette_actions
        .into_iter()
        .map(|(title, icon, action, path)| PaletteAction {
            shortcut: shortcut_map.get(&action).cloned(),
            indent: false,
            title,
            icon,
            action,
            path,
        })
        .collect())
}

fn modified_ms(path: &std::path::Path) -> Option<u64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    let elapsed = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(elapsed.as_millis() as u64)
}

/// most recently modified first: recency tiebreaks equal fuzzy scores
fn get_all_note_paths(
    file_derived: &FileDerived,
    notes_dir: Option<&std::path::Path>,
) -> Result<Vec<String>> {
    let mut paths: Vec<String> = file_derived.paths().iter().cloned().collect();
    paths.sort_by_cached_key(|path| {
        let modified = notes_dir.and_then(|dir| modified_ms(&dir.join(path)));
        std::cmp::Reverse(modified.unwrap_or(0))
    });
    Ok(paths)
}
