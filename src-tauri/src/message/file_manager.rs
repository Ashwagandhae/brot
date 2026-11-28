use anyhow::Context;
use anyhow::Result;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::MappedMutexGuard;
use tokio::sync::OnceCell;
use tokio::task::JoinSet;

use tokio::{fs, sync::Mutex};

use crate::message::file_derived::FileDerived;
use crate::message::file_derived::FileUpdateWatcher;
#[derive(Debug, Clone)]
pub struct LoadedTracker {
    file_derived: FileDerived,
    loaded: bool,
}

pub struct FileManager {
    folder: Folder,
    tracker: Arc<Mutex<LoadedTracker>>,
}

/// Notes live:
/// - on desktop based on settings path
/// - on android in app private storage
#[derive(Debug, Clone)]
pub struct Folder {
    dir_path: Option<PathBuf>,
}

impl Folder {
    #[allow(unused_variables)]
    pub fn new(app: AppHandle, path: Option<PathBuf>) -> Result<Self> {
        #[cfg(not(target_os = "android"))]
        {
            Ok(Self { dir_path: path })
        }

        #[cfg(target_os = "android")]
        {
            use anyhow::anyhow;
            use tauri::Manager;
            let dir = app
                .path()
                .app_data_dir()
                .map_err(|e| anyhow!("no app data dir: {e}"))?
                .join("notes");
            std::fs::create_dir_all(&dir)?;
            Ok(Self {
                dir_path: Some(dir),
            })
        }
    }

    pub fn dir_path(&self) -> Option<PathBuf> {
        self.dir_path.clone()
    }

    fn resolve(&self, path: &str) -> Result<PathBuf> {
        self.dir_path
            .as_ref()
            .map(|p| p.join(path))
            .context("no path specified")
    }
}

impl FileManager {
    pub fn new(handle: AppHandle, path: Option<PathBuf>) -> Result<Self> {
        Ok(Self {
            folder: Folder::new(handle, path)?,
            tracker: Arc::new(Mutex::new(LoadedTracker {
                loaded: false,
                file_derived: FileDerived::new(),
            })),
        })
    }

    pub fn dir_path(&self) -> Option<PathBuf> {
        self.folder.dir_path()
    }

    pub async fn reload_files(&self) -> Result<()> {
        let paths: Vec<String> = self
            .read_dir()
            .await?
            .into_iter()
            .filter(|path| path.ends_with(".typ"))
            .collect();

        let mut tracker = self.tracker.lock().await;
        for path in tracker.file_derived.paths().clone() {
            tracker.file_derived.remove_file(&path);
        }

        let mut join_set: JoinSet<
            Result<Option<Box<dyn FnOnce(&mut FileDerived) + Send + 'static>>>,
        > = JoinSet::new();

        for path in paths {
            let file_derived_snapshot = Arc::new(tracker.file_derived.clone());

            let folder = self.folder.clone();
            join_set.spawn(async move {
                let contents = LazyFile::new(&path, folder);

                let action = file_derived_snapshot
                    .add_file_action(&path, &contents)
                    .await?;

                let boxed_action = action
                    .map(|f| Box::new(f) as Box<dyn FnOnce(&mut FileDerived) + Send + 'static>);

                Ok(boxed_action)
            });
        }

        while let Some(res) = join_set.join_next().await {
            let action = res??;
            if let Some(action) = action {
                action(&mut tracker.file_derived);
            }
        }

        tracker.loaded = true;
        Ok(())
    }

    pub async fn derived(&'_ self) -> Result<MappedMutexGuard<'_, FileDerived>> {
        let lock = {
            let lock = self.tracker.lock().await;
            if !lock.loaded {
                drop(lock);
                self.reload_files().await?;
                self.tracker.lock().await
            } else {
                lock
            }
        };
        Ok(tokio::sync::MutexGuard::<'_, LoadedTracker>::map(
            lock,
            |x| &mut x.file_derived,
        ))
    }
    pub async fn read(&self, path: &str) -> Result<Option<String>> {
        read(&self.folder, path).await
    }
    pub async fn file_exists(&self, path: &str) -> Result<bool> {
        Ok(fs::try_exists(self.folder.resolve(path)?).await?)
    }
    pub async fn read_dir(&self) -> Result<Vec<String>> {
        let mut entries = fs::read_dir(self.folder.resolve("./")?).await?;
        let mut paths = Vec::new();
        while let Some(entry) = entries.next_entry().await? {
            paths.push(
                entry
                    .file_name()
                    .into_string()
                    .expect("invalid entry string"),
            );
        }
        Ok(paths)
    }
    pub async fn remove_file(&self, path: &str) -> Result<()> {
        fs::remove_file(self.folder.resolve(path)?).await?;
        self.tracker.lock().await.file_derived.remove_file(path);
        Ok(())
    }

    pub async fn write(&self, path: &str, contents: String) -> Result<()> {
        fs::write(self.folder.resolve(path)?, contents).await?;
        {
            let mut tracker = self.tracker.lock().await;
            tracker.file_derived.remove_file(path);
            tracker
                .file_derived
                .add_file(path, &LazyFile::new(path, self.folder.clone()))
                .await?;
        }
        Ok(())
    }
}
pub struct LazyFile {
    path: String,
    contents: OnceCell<Option<String>>,
    folder: Folder,
}
impl LazyFile {
    pub fn new(path: &str, folder: Folder) -> LazyFile {
        LazyFile {
            path: path.to_owned(),
            contents: OnceCell::new(),
            folder,
        }
    }

    pub async fn get(&self) -> Result<Option<&str>> {
        let content = self
            .contents
            .get_or_try_init(|| async { read(&self.folder, &self.path).await })
            .await?;

        Ok(content.as_deref())
    }
}
async fn read(folder: &Folder, path: &str) -> Result<Option<String>> {
    let path = folder.resolve(path)?;
    match fs::read_to_string(path).await {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
