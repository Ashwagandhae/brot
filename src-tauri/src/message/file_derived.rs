use std::collections::{HashMap, HashSet};

use anyhow::Result;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use ts_rs::TS;

use brot_location::NamedLocation;
use brot_typst::extract_first_metadata;
use brot_typst::snippet::extract_snippet_meta;

use crate::{
    message::{
        action::Actions,
        file_manager::LazyFile,
        tag::{TitleWord, parse_title_words},
        title::path_to_title,
    },
};

#[derive(Serialize, Deserialize, Default, Clone, TS, Debug)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TagConfig {
    pub abbreviation: Option<String>,
    pub hue: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct FileDerived {
    pin_config: SingleFileConfig<Vec<String>>,
    actions_config: SingleFileConfig<Actions>,
    tag_configs: TagConfigs,
    locations: Locations,
    snippets: Snippets,
    paths: HashSet<String>,
}

impl FileDerived {
    pub fn new() -> Self {
        Self {
            pin_config: SingleFileConfig::new("pin"),
            actions_config: SingleFileConfig::new("action"),
            tag_configs: TagConfigs::new(),
            locations: Locations::new(),
            snippets: Snippets::new(),
            paths: HashSet::new(),
        }
    }
    pub fn pin_config(&self) -> Option<&Vec<String>> {
        self.pin_config.get()
    }
    pub fn actions_config(&self) -> Option<&Actions> {
        self.actions_config.get()
    }
    pub fn tag_configs(&self) -> &HashMap<Vec<String>, TagConfig> {
        &self.tag_configs.0
    }
    pub fn locations(&self) -> &HashMap<String, NamedLocation> {
        &self.locations.0
    }
    pub fn snippets(&self) -> &HashMap<String, SnippetNote> {
        &self.snippets.0
    }
    pub fn paths(&self) -> &HashSet<String> {
        &self.paths
    }
}
impl FileUpdateWatcher for FileDerived {
    async fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> Result<Option<impl FnOnce(&mut Self) + 'static>> {
        let pin_action = self.pin_config.add_file_action(path, contents).await?;
        let actions_action = self.actions_config.add_file_action(path, contents).await?;
        let tag_action = self.tag_configs.add_file_action(path, contents).await?;
        let location_action = self.locations.add_file_action(path, contents).await?;
        let snippet_action = self.snippets.add_file_action(path, contents).await?;
        let path = path.to_owned();
        Ok(Some(move |sel: &mut FileDerived| {
            sel.paths.insert(path);
            if let Some(pin_action) = pin_action {
                pin_action(&mut sel.pin_config)
            }
            if let Some(actions_action) = actions_action {
                actions_action(&mut sel.actions_config)
            }
            if let Some(tag_action) = tag_action {
                tag_action(&mut sel.tag_configs)
            }
            if let Some(location_action) = location_action {
                location_action(&mut sel.locations)
            }
            if let Some(snippet_action) = snippet_action {
                snippet_action(&mut sel.snippets)
            }
        }))
    }
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static> {
        let pin_action = self.pin_config.remove_file_action(path);
        let actions_action = self.actions_config.remove_file_action(path);
        let tag_action = self.tag_configs.remove_file_action(path);
        let location_action = self.locations.remove_file_action(path);
        let snippet_action = self.snippets.remove_file_action(path);
        let path = path.to_owned();
        Some(move |sel: &mut FileDerived| {
            sel.paths.remove(&path);
            if let Some(pin_action) = pin_action {
                pin_action(&mut sel.pin_config)
            }
            if let Some(actions_action) = actions_action {
                actions_action(&mut sel.actions_config)
            }
            if let Some(tag_action) = tag_action {
                tag_action(&mut sel.tag_configs)
            }
            if let Some(location_action) = location_action {
                location_action(&mut sel.locations)
            }
            if let Some(snippet_action) = snippet_action {
                snippet_action(&mut sel.snippets)
            }
        })
    }
}

// removes any files that aren't in the folder, and adds any files that are in meta

pub trait FileUpdateWatcher {
    fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> impl std::future::Future<Output = Result<Option<impl FnOnce(&mut Self) + 'static>>>;
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static>;
    fn add_file(
        &mut self,
        path: &str,
        contents: &LazyFile,
    ) -> impl std::future::Future<Output = Result<()>> {
        async {
            let action = self.add_file_action(path, contents).await?;
            if let Some(action) = action {
                action(self);
            }
            Ok(())
        }
    }
    fn remove_file(&mut self, path: &str) {
        let action = self.remove_file_action(path);
        if let Some(action) = action {
            action(self);
        }
    }
}
#[derive(Debug, Clone)]
pub struct TagConfigs(HashMap<Vec<String>, TagConfig>);
impl TagConfigs {
    fn new() -> Self {
        Self(HashMap::new())
    }
}

fn parse_tagged_title(path: &str, tag: &str) -> Option<Vec<TitleWord>> {
    if let [TitleWord::Tag(first), rest @ ..] = parse_title_words(path).as_slice() {
        if let [first_tag_part] = &first[..] {
            if first_tag_part == tag {
                return Some(rest.to_vec());
            }
        }
    }
    None
}

fn parse_starts_with_config(path: &str) -> Option<Vec<TitleWord>> {
    parse_tagged_title(path, "cfg")
}

#[derive(Deserialize, Clone, Debug)]
pub struct LocationNoteMeta {
    lat: f64,
    lon: f64,
    radius: Option<f64>,
    name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Locations(HashMap<String, NamedLocation>);

impl Locations {
    fn new() -> Self {
        Self(HashMap::new())
    }
}

/// the default place name from a @location note's title
fn parse_location_title(path: &str) -> Option<String> {
    let rest = parse_tagged_title(path, "location")?;
    let name = rest
        .iter()
        .filter_map(|word| match word {
            TitleWord::Content(word) => Some(word.as_str()),
            TitleWord::Tag(_) => None,
        })
        .collect::<Vec<_>>()
        .join(" ");
    (!name.is_empty()).then_some(name)
}

impl FileUpdateWatcher for Locations {
    async fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> Result<Option<impl FnOnce(&mut Self) + 'static>> {
        let Some(default_name) = parse_location_title(path) else {
            return Ok(None);
        };
        let Some(contents) = contents.get().await? else {
            return Ok(None);
        };
        let Some(meta) = extract_first_metadata::<LocationNoteMeta>(contents) else {
            return Ok(None);
        };
        let path = path.to_owned();
        Ok(Some(move |sel: &mut Locations| {
            sel.0.insert(
                path,
                NamedLocation {
                    name: meta.name.unwrap_or(default_name),
                    lat: meta.lat,
                    lon: meta.lon,
                    radius: meta.radius.unwrap_or(50.0),
                },
            );
        }))
    }
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static> {
        parse_location_title(path)?;
        let path = path.to_owned();
        Some(move |sel: &mut Locations| {
            sel.0.remove(&path);
        })
    }
}

#[derive(Debug, Clone)]
pub struct SnippetNote {
    pub title: String,
    pub keyword: Option<String>,
    pub arg_names: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Snippets(HashMap<String, SnippetNote>);

impl Snippets {
    fn new() -> Self {
        Self(HashMap::new())
    }
}

/// the display title of a note carrying a -snippet tag anywhere: the
/// full title with only the redundant snippet tag removed
fn parse_snippet_title(path: &str) -> Option<String> {
    let title = path_to_title(path);
    // parse_title_words splits the same way, so the words line up
    let words = parse_title_words(path);
    let mut tagged = false;
    let kept: Vec<&str> = title
        .split_whitespace()
        .zip(&words)
        .filter_map(|(raw, word)| {
            let is_snippet_tag = matches!(
                word,
                TitleWord::Tag(parts) if parts.first().is_some_and(|p| p == "snippet")
            );
            if is_snippet_tag {
                tagged = true;
                None
            } else {
                Some(raw)
            }
        })
        .collect();
    if !tagged {
        return None;
    }
    let kept = kept.join(" ");
    Some(if kept.is_empty() { title } else { kept })
}

impl FileUpdateWatcher for Snippets {
    async fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> Result<Option<impl FnOnce(&mut Self) + 'static>> {
        let Some(title) = parse_snippet_title(path) else {
            return Ok(None);
        };
        let Some(contents) = contents.get().await? else {
            return Ok(None);
        };
        let Some(meta) = extract_snippet_meta(contents) else {
            return Ok(None);
        };
        let path = path.to_owned();
        Ok(Some(move |sel: &mut Snippets| {
            sel.0.insert(
                path,
                SnippetNote {
                    title,
                    keyword: meta.keyword,
                    arg_names: meta.arg_names,
                },
            );
        }))
    }
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static> {
        parse_snippet_title(path)?;
        let path = path.to_owned();
        Some(move |sel: &mut Snippets| {
            sel.0.remove(&path);
        })
    }
}

fn parse_tag_config_title(path: &str) -> Option<Vec<String>> {
    let title_words = parse_starts_with_config(path)?;
    if let [TitleWord::Tag(tag)] = &title_words[..] {
        Some(tag.clone())
    } else {
        None
    }
}

impl FileUpdateWatcher for TagConfigs {
    async fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> Result<Option<impl FnOnce(&mut Self) + 'static>> {
        let Some(tag) = parse_tag_config_title(path) else {
            return Ok(None);
        };
        let Some(contents) = contents.get().await? else {
            return Ok(None);
        };
        let Some(config) = extract_first_metadata(contents) else {
            return Ok(None);
        };
        Ok(Some(move |sel: &mut TagConfigs| {
            sel.0.insert(tag, config);
        }))
    }
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static> {
        let Some(tag) = parse_tag_config_title(path) else {
            return None;
        };
        Some(move |sel: &mut TagConfigs| {
            sel.0.remove(&tag);
        })
    }
}

#[derive(Debug, Clone)]
pub struct SingleFileConfig<T> {
    key: String,
    config: Option<T>,
}

impl<T> SingleFileConfig<T> {
    fn new(key: &str) -> Self {
        Self {
            key: key.to_owned(),
            config: None,
        }
    }
    fn file_name_matches(&self, path: &str) -> bool {
        let Some(title_words) = parse_starts_with_config(path) else {
            return false;
        };
        if let [TitleWord::Content(word)] = &title_words[..] {
            word == &self.key
        } else {
            false
        }
    }
    fn get(&self) -> Option<&T> {
        self.config.as_ref()
    }
}

impl<T: DeserializeOwned + 'static> FileUpdateWatcher for SingleFileConfig<T> {
    async fn add_file_action(
        &self,
        path: &str,
        contents: &LazyFile,
    ) -> Result<Option<impl FnOnce(&mut Self) + 'static>> {
        if self.file_name_matches(path) {
            let contents = contents.get().await?;
            if let Some(contents) = contents {
                let config = extract_first_metadata(contents);
                return Ok(Some(move |sel: &mut SingleFileConfig<T>| {
                    sel.config = config
                }));
            }
        }
        Ok(None)
    }
    fn remove_file_action(&self, path: &str) -> Option<impl FnOnce(&mut Self) + 'static> {
        if self.file_name_matches(path) {
            Some(|sel: &mut SingleFileConfig<T>| {
                sel.config = None;
            })
        } else {
            None
        }
    }
}
