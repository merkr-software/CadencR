use std::fs;
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use futures::StreamExt;
use uuid::Uuid;

use super::{journal_directory, BootIdentity, Journal};

impl Journal {
    pub(in crate::domain::agents::process_sessions) async fn reap(&self) -> Result<()> {
        self.reap_entries(entry_ids(self.directory.clone()).await?)
            .await
    }

    /// The cleanup-only mode needs no boot identity when there is no proof
    /// to inspect. Discover the same entries before opening the boot scope.
    pub(in crate::domain::agents::process_sessions) async fn reap_for_quit(
        database: &Path,
        database_key: &str,
        boot: impl Future<Output = io::Result<BootIdentity>>,
    ) -> Result<()> {
        let directory = journal_directory(database, database_key)?;
        let ids = entry_ids(directory.clone()).await?;
        if ids.is_empty() {
            return Ok(());
        }
        Self::new(directory, boot.await?).reap_entries(ids).await
    }

    async fn reap_entries(&self, ids: Vec<Uuid>) -> Result<()> {
        let outcomes = futures::stream::iter(ids)
            .map(|id| self.finish(id))
            .buffer_unordered(4)
            .collect::<Vec<_>>()
            .await;
        for outcome in outcomes {
            outcome?;
        }
        Ok(())
    }
}

async fn entry_ids(directory: PathBuf) -> Result<Vec<Uuid>> {
    tokio::task::spawn_blocking(move || entries(&directory)).await?
}

fn entries(directory: &Path) -> Result<Vec<Uuid>> {
    match fs::symlink_metadata(directory) {
        Ok(metadata) => anyhow::ensure!(metadata.is_dir(), "invalid process journal directory"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    }
    let mut ids = Vec::new();
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            let id = path
                .file_stem()
                .and_then(|name| name.to_str())
                .context("invalid process journal filename")?;
            ids.push(id.parse().context("invalid process journal identifier")?);
        }
    }
    Ok(ids)
}
