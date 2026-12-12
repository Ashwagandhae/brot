use std::collections::HashMap;

use note::Note;
use note::{create_note, read_note, write_note};
use serde::{Deserialize, Serialize};
use settings::{Settings, write_settings};
use ts_rs::TS;

use crate::device_location::GeoPosition;
use crate::message::action::{Actions, PartialActionFilter};
use crate::message::file_derived::TagConfig;
use crate::message::history::{HistoryEntry, note_at_commit, note_history};
use crate::message::note::update_path;
use crate::message::palette::{create_palette, delete_palette, search_palette};
use crate::message::palette_action::{Matched, PaletteAction};
use brot_searcher::SearcherId;
use crate::message::settings::read_settings_file;
use crate::message::suggester::{
    SuggesterSource, Suggestion, create_suggester, delete_suggester, search_suggester,
};
use brot_git::{SyncDetail, SyncStatus};
use brot_typst::previewer::utf16::Utf16Index;
use brot_typst::previewer::{PreviewerResult, SelectionHtmlResult, SourceChange};
use brot_typst::snippet::SnippetEval;
use crate::message::snippet::{SnippetInfo, SnippetUsage};
use crate::state::AppState;

use anyhow::{Context, Result};

pub mod action;
pub mod file_derived;
pub mod file_manager;
pub mod history;
pub mod locater;
pub mod note;
pub mod palette;
pub mod palette_action;
pub mod settings;
pub mod snippet;
pub mod suggester;
pub mod tag;
pub mod title;

#[derive(Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum ClientMessage {
    GetSettings,
    #[serde(rename_all = "camelCase")]
    UpdateSettings {
        settings: Settings,
    },
    #[serde(rename_all = "camelCase")]
    GetNote {
        path: String,
    },
    #[serde(rename_all = "camelCase")]
    UpdateNote {
        path: String,
        note: Note,
    },
    #[serde(rename_all = "camelCase")]
    UpdatePath {
        current_path: String,
        new_title: String,
    },
    #[serde(rename_all = "camelCase")]
    CreateNote {
        title: String,
    },
    #[serde(rename_all = "camelCase")]
    GetNoteHistory {
        path: String,
    },
    #[serde(rename_all = "camelCase")]
    GetNoteAtCommit {
        path: String,
        commit_id: String,
    },
    #[serde(rename_all = "camelCase")]
    CreatePalette {
        palette_key: String,
        filters: Vec<PartialActionFilter>,
    },
    #[serde(rename_all = "camelCase")]
    DeletePalette {
        id: SearcherId,
    },
    #[serde(rename_all = "camelCase")]
    CreateSuggester {
        suggester_source: SuggesterSource,
    },
    #[serde(rename_all = "camelCase")]
    SearchSuggester {
        id: SearcherId,
        search: String,
    },
    #[serde(rename_all = "camelCase")]
    DeleteSuggester {
        id: SearcherId,
    },
    #[serde(rename_all = "camelCase")]
    SearchPalette {
        id: SearcherId,
        search: String,
        start: u32,
        end: u32,
    },
    GetPinned,
    GetActions,
    GetTagConfigs,
    Refresh,
    #[serde(rename_all = "camelCase")]
    PreviewerUpdateSource {
        change: SourceChange,
        editor_view_id: String,
    },
    GetClipboardHtml,
    GitSync,
    GitCommit,
    GetLocation,
    GetSnippets,
    #[serde(rename_all = "camelCase")]
    CreateSnippetPalette {
        usage: SnippetUsage,
    },
    #[serde(rename_all = "camelCase")]
    MarkSnippetUsed {
        path: String,
        usage: SnippetUsage,
    },
    #[serde(rename_all = "camelCase")]
    EvaluateSnippet {
        path: String,
        /// JSON-encoded typst values, positional
        args: Vec<String>,
        /// resolves the lazy title generator when present
        #[serde(default)]
        title_args: Option<Vec<String>>,
    },
    GetGitStatus,
    GetGitSyncDetail,
    #[serde(rename_all = "camelCase")]
    PreviewerSelectionHtml {
        editor_view_id: String,
        replace: Option<String>,
        range: std::ops::Range<Utf16Index>,
    },
    #[serde(rename_all = "camelCase")]
    PreviewerCloseEditorView {
        editor_view_id: String,
    },
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
/// ServerMessage's enum variant names must match ClientMessage's enum variant names
pub enum ServerMessage {
    GetSettings(Settings),
    UpdateSettings,
    GetNote(Option<Note>),
    UpdateNote,
    UpdatePath(Option<String>),
    CreateNote(Option<String>),
    GetNoteHistory(Vec<HistoryEntry>),
    GetNoteAtCommit(Option<String>),
    Note(Option<Note>),
    CreatePalette(SearcherId),
    SearchPalette(Option<Vec<Matched<PaletteAction>>>),
    DeletePalette,
    CreateSuggester(SearcherId),
    SearchSuggester(Option<Vec<Matched<Suggestion>>>),
    DeleteSuggester,
    GetPinned(Vec<String>),
    GetActions(Actions),
    GetTagConfigs(HashMap<String, TagConfig>),
    Refresh,
    GetClipboardHtml(Option<String>),
    GitSync,
    GitCommit,
    GetLocation(Option<GeoPosition>),
    GetSnippets(Vec<SnippetInfo>),
    CreateSnippetPalette(SearcherId),
    MarkSnippetUsed,
    EvaluateSnippet(SnippetEval),
    GetGitStatus(SyncStatus),
    GetGitSyncDetail(SyncDetail),
    PreviewerUpdateSource(PreviewerResult),
    PreviewerSelectionHtml(SelectionHtmlResult),
    PreviewerCloseEditorView,
}

pub async fn handle_message(message: ClientMessage, state: &AppState) -> Result<ServerMessage> {
    use ClientMessage::*;
    match message {
        GetSettings => Ok(ServerMessage::GetSettings(
            state.settings.lock().await.clone(),
        )),
        UpdateSettings { settings } => {
            write_settings(state, settings).await?;
            Ok(ServerMessage::UpdateSettings)
        }
        GetNote { path } => Ok(ServerMessage::Note(read_note(state, &path).await?)),
        UpdateNote { path, note } => {
            write_note(state, &path, note).await?;
            Ok(ServerMessage::UpdateNote)
        }
        UpdatePath {
            current_path,
            new_title,
        } => Ok(ServerMessage::UpdatePath(
            update_path(state, current_path, new_title).await?,
        )),
        CreateNote { title } => {
            let path = create_note(state, title).await?;
            Ok(ServerMessage::CreateNote(path))
        }
        GetNoteHistory { path } => Ok(ServerMessage::GetNoteHistory(
            note_history(state, path).await?,
        )),
        GetNoteAtCommit { path, commit_id } => Ok(ServerMessage::GetNoteAtCommit(
            note_at_commit(state, path, commit_id).await?,
        )),
        CreatePalette {
            palette_key,
            filters,
        } => Ok(ServerMessage::CreatePalette(
            create_palette(state, palette_key, filters).await?,
        )),
        SearchPalette {
            id,
            search,
            start,
            end,
        } => Ok(ServerMessage::SearchPalette(
            search_palette(state, id, search, start..end).await?,
        )),
        DeletePalette { id } => {
            delete_palette(state, id).await;
            Ok(ServerMessage::DeletePalette)
        }
        CreateSuggester { suggester_source } => Ok(ServerMessage::CreateSuggester(
            create_suggester(state, suggester_source).await?,
        )),
        SearchSuggester { id, search } => Ok(ServerMessage::SearchSuggester(
            search_suggester(state, id, search).await?,
        )),
        DeleteSuggester { id } => {
            delete_suggester(state, id).await;
            Ok(ServerMessage::DeleteSuggester)
        }
        GetPinned => Ok(ServerMessage::GetPinned(
            state
                .file_manager
                .derived()
                .await?
                .pin_config()
                .cloned()
                .unwrap_or(Vec::new()),
        )),
        GetTagConfigs => Ok(ServerMessage::GetTagConfigs(
            state
                .file_manager
                .derived()
                .await?
                .tag_configs()
                .iter()
                .map(|(key, val)| (key.join("--"), val.clone()))
                .collect(),
        )),
        Refresh => {
            let config_path = state.config_path.clone();
            *state.settings.lock().await =
                tokio::task::spawn_blocking(move || read_settings_file(&config_path)).await??;
            println!("reloading files...");
            state.file_manager.reload_files().await?;
            println!("reloaded");

            Ok(ServerMessage::Refresh)
        }
        GetActions => Ok(ServerMessage::GetActions(
            state
                .file_manager
                .derived()
                .await?
                .actions_config()
                .context("no actions")?
                .clone(),
        )),
        PreviewerUpdateSource {
            change,
            editor_view_id,
        } => {
            let mut previewer = state.previewer.lock().await;
            let res = previewer.update_source(change, editor_view_id);
            Ok(ServerMessage::PreviewerUpdateSource(res))
        }
        GetClipboardHtml => Ok(ServerMessage::GetClipboardHtml(
            crate::clipboard::read_clipboard_html(),
        )),
        GitSync => {
            state.git.request_sync();
            Ok(ServerMessage::GitSync)
        }
        GitCommit => {
            state.git.request_commit();
            Ok(ServerMessage::GitCommit)
        }
        GetLocation => Ok(ServerMessage::GetLocation(
            crate::device_location::current_location(&state.handle).await,
        )),
        GetSnippets => Ok(ServerMessage::GetSnippets(
            snippet::get_snippets(state).await?,
        )),
        CreateSnippetPalette { usage } => Ok(ServerMessage::CreateSnippetPalette(
            snippet::create_snippet_palette(state, usage).await?,
        )),
        MarkSnippetUsed { path, usage } => {
            snippet::mark_snippet_used(state, path, usage).await?;
            Ok(ServerMessage::MarkSnippetUsed)
        }
        EvaluateSnippet {
            path,
            args,
            title_args,
        } => Ok(ServerMessage::EvaluateSnippet(
            snippet::evaluate_snippet(state, path, args, title_args).await?,
        )),
        GetGitStatus => Ok(ServerMessage::GetGitStatus(state.git.status().await)),
        GetGitSyncDetail => Ok(ServerMessage::GetGitSyncDetail(state.git.detail().await)),
        PreviewerSelectionHtml {
            editor_view_id,
            replace,
            range,
        } => {
            let mut previewer = state.previewer.lock().await;
            let res = previewer.selection_html(editor_view_id, replace, range);
            Ok(ServerMessage::PreviewerSelectionHtml(res))
        }
        PreviewerCloseEditorView { editor_view_id } => {
            let mut previewer = state.previewer.lock().await;
            previewer.close_editor_view(editor_view_id);
            Ok(ServerMessage::PreviewerCloseEditorView)
        }
    }
}

#[derive(Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerResult {
    Ok { message: ServerMessage },
    Err { error: String },
}
pub async fn handle_message_and_errors(message: ClientMessage, state: &AppState) -> ServerResult {
    let response = handle_message(message, state).await;

    match response {
        Ok(message) => ServerResult::Ok { message },
        Err(error) => {
            println!("server err: {}", error.to_string());
            ServerResult::Err {
                error: error.to_string(),
            }
        }
    }
}
