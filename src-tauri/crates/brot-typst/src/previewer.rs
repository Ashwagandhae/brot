use serde::{Deserialize, Serialize};
use span_index::SpanIndex;
use std::{collections::HashMap, ops::Range};
use ts_rs::TS;
use typst::{WorldExt, diag::Warned};
use utf16::{Utf16Index, to_utf8_range, to_utf16_range};
use world::SimpleWorld;

use typst_html::HtmlDocument;

pub mod extract;
pub mod html_node;
pub mod span_index;
pub mod utf16;
pub mod world;

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum SourceChange {
    Replace(String),
    Edits(Vec<(Range<Utf16Index>, String)>),
}

pub struct Previewer {
    worlds: HashMap<String, SimpleWorld>,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type")]
pub enum UpdateSourceError {
    NoMainSource,
    CompileFailure { diags: Vec<Diagnostic> },
    Uninitialized,
    WrongVersion,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Diagnostic {
    range: Range<Utf16Index>,
    message: String,
    hints: Vec<(String, Option<Range<Utf16Index>>)>,
    severity: Severity,
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type")]
pub enum PreviewerResult {
    Ok { value: SpanIndex },
    Err { err: UpdateSourceError },
}
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type")]
pub enum SelectionHtmlResult {
    Ok { value: String },
    Err { err: UpdateSourceError },
}
impl Previewer {
    pub fn new() -> Self {
        Self {
            worlds: HashMap::new(),
        }
    }
    pub fn update_source(
        &mut self,
        change: SourceChange,
        editor_view_id: String,
    ) -> PreviewerResult {
        let res = self.update_source_res(change, editor_view_id);
        match res {
            Ok(value) => PreviewerResult::Ok { value },
            Err(err) => {
                println!("got err, {:?}", err);
                PreviewerResult::Err { err }
            }
        }
    }
    pub fn close_editor_view(&mut self, editor_view_id: String) {
        let world = self.worlds.remove(&editor_view_id);
        println!(
            "closed {}editor view {}",
            if world.is_none() { "non-existing " } else { "" },
            editor_view_id,
        );
    }
    fn update_source_res(
        &mut self,
        change: SourceChange,
        editor_view_id: String,
    ) -> Result<SpanIndex, UpdateSourceError> {
        let world = self
            .worlds
            .entry(editor_view_id.clone())
            .or_insert(SimpleWorld::new());

        let source = world.main_source_mut();
        match change {
            SourceChange::Replace(new_source) => {
                source.replace(&new_source);
            }
            SourceChange::Edits(edits) => {
                for (range, replacement) in &edits {
                    let range = to_utf8_range(source.text(), range).expect("invalid range");
                    source.edit(range.clone(), replacement);
                }
            }
        }
        let Warned { output, .. } = typst::compile::<HtmlDocument>(world);
        let document = output.map_err(|diags| compile_failure(world, &diags))?;
        Ok(SpanIndex::new(&world, &document))
    }
    pub fn selection_html(
        &mut self,
        editor_view_id: String,
        replace: Option<String>,
        range: Range<Utf16Index>,
    ) -> SelectionHtmlResult {
        match self.selection_html_res(editor_view_id, replace, range) {
            Ok(value) => SelectionHtmlResult::Ok { value },
            Err(err) => {
                println!("got err, {:?}", err);
                SelectionHtmlResult::Err { err }
            }
        }
    }
    fn selection_html_res(
        &mut self,
        editor_view_id: String,
        replace: Option<String>,
        range: Range<Utf16Index>,
    ) -> Result<String, UpdateSourceError> {
        let world = self
            .worlds
            .entry(editor_view_id)
            .or_insert(SimpleWorld::new());

        if let Some(new_source) = replace {
            world.main_source_mut().replace(&new_source);
        }

        let Warned { output, .. } = typst::compile::<HtmlDocument>(world);
        let document = output.map_err(|diags| compile_failure(world, &diags))?;

        // a range that doesn't fit the source (e.g. a view that was never
        // synced) must not panic: it kills the actix worker thread
        let Some(selection) = to_utf8_range(world.main_source().text(), &range) else {
            return Err(UpdateSourceError::Uninitialized);
        };
        extract::extract_selection(world, &document, selection)
            .map_err(|diags| compile_failure(world, &diags))
    }
}

fn compile_failure(world: &SimpleWorld, diags: &[typst::diag::SourceDiagnostic]) -> UpdateSourceError {
    let text = world.main_source().text();
    UpdateSourceError::CompileFailure {
        diags: diags
            .iter()
            .filter_map(|diag| {
                Some(Diagnostic {
                    range: to_utf16_range(&text, &world.range(diag.span)?)?,
                    message: diag.message.to_string(),
                    severity: match diag.severity {
                        typst::diag::Severity::Error => Severity::Error,
                        typst::diag::Severity::Warning => Severity::Warning,
                    },
                    hints: diag
                        .hints
                        .iter()
                        .map(|hint| {
                            (
                                hint.v.to_string(),
                                world
                                    .range(diag.span)
                                    .and_then(|range| to_utf16_range(&text, &range)),
                            )
                        })
                        .collect(),
                })
            })
            .collect(),
    }
}
