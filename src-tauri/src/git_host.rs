use brot_git::{GitConfig, GitHost, SyncStatus};
use futures::future::BoxFuture;
use tauri::{AppHandle, Emitter};

use crate::message::settings::Settings;

pub struct TauriGitHost(pub AppHandle);

impl GitHost for TauriGitHost {
    fn spawn(&self, future: BoxFuture<'static, ()>) {
        tauri::async_runtime::spawn(future);
    }

    fn emit_status(&self, status: SyncStatus) {
        let _ = self.0.emit("git-status", status);
    }

    fn emit_files_changed(&self) {
        let _ = self.0.emit("git-files-changed", ());
    }

    fn current_location(&self) -> BoxFuture<'static, Option<brot_git::GeoLocation>> {
        let handle = self.0.clone();
        Box::pin(async move {
            let position = crate::device_location::current_location(&handle).await?;
            Some(brot_git::GeoLocation {
                lat: position.lat,
                lon: position.lon,
                alt: position.alt,
            })
        })
    }
}

pub fn git_config_from_settings(settings: &Settings) -> Option<GitConfig> {
    Some(GitConfig {
        url: settings.git_url.clone().filter(|url| !url.is_empty())?,
        username: settings.git_username.clone().filter(|u| !u.is_empty()),
        token: settings.git_token.clone().filter(|t| !t.is_empty()),
    })
}
