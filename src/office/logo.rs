//! The office's logo, which hangs on the wall and stands beside the project's
//! name: a small PNG kept in the database, so a backup of it needs no file.
use std::time::Duration;

use rusqlite::{OptionalExtension, params};
use sha2::{Digest, Sha256};

use super::{OfficeService, hub::Effect, team, view};
use crate::{
    AppError, AppResult,
    access::{self, Need, require_project},
    auth::{Actor, refresh_actor_connection},
    clock::unix_now,
    files::{Fit, small_png},
};

/// The largest picture someone may upload. What is kept is far smaller.
pub(crate) const MAX_LOGO_BYTES: usize = 5 * 1024 * 1024;
const LOGO_SIDE: u32 = 256;
/// How long an upload waits for the picture before it.
const DECODE_WAIT: Duration = Duration::from_secs(20);

/// A logo as the browser gets it.
pub(crate) struct Logo {
    pub png: Vec<u8>,
    pub tag: String,
}

pub(super) fn logo_url(project_id: &str, tag: &str) -> String {
    format!("/api/projects/{project_id}/office/logo?v={tag}")
}

impl OfficeService {
    /// Keeps a picture as the office's logo, and returns its address.
    pub(crate) async fn set_logo(
        &self,
        actor: &Actor,
        project_id: &str,
        bytes: Vec<u8>,
    ) -> AppResult<String> {
        actor.require_browser()?;
        if bytes.is_empty() || bytes.len() > MAX_LOGO_BYTES {
            return Err(AppError::validation(
                "logo",
                format!(
                    "must contain 1 byte to {} MiB",
                    MAX_LOGO_BYTES / (1024 * 1024)
                ),
            ));
        }
        let png = self
            .decodes
            .turn_within(DECODE_WAIT)
            .await?
            .run(move || small_png("logo", &bytes, LOGO_SIDE, Fit::Contain))
            .await??;
        let tag = hex::encode(&Sha256::digest(&png)[..8]);
        let url = logo_url(project_id, &tag);
        self.write_logo(actor, project_id, Some((png, tag))).await?;
        Ok(url)
    }

    pub(crate) async fn remove_logo(&self, actor: &Actor, project_id: &str) -> AppResult<()> {
        actor.require_browser()?;
        self.write_logo(actor, project_id, None).await
    }

    async fn write_logo(
        &self,
        actor: &Actor,
        project_id: &str,
        logo: Option<(Vec<u8>, String)>,
    ) -> AppResult<()> {
        let actor = actor.clone();
        let project = project_id.to_owned();
        self.db
            .transaction(move |tx| {
                let now = unix_now()?;
                let actor = refresh_actor_connection(tx, &actor)?;
                require_project(tx, &actor, &project, Need::Board, false)?;
                view::require_office(tx, &project)?;
                let (png, tag) = logo.unzip();
                tx.execute(
                    "UPDATE offices SET logo=?1,logo_tag=?2,updated_at=?3,revision=revision+1
                     WHERE project_id=?4",
                    params![png, tag, now, project],
                )?;
                team::office_activity(tx, &actor, &project, "office.updated", now)?;
                Ok(())
            })
            .await?;
        self.hub.apply(project_id, vec![Effect::News], unix_now()?);
        Ok(())
    }

    pub(crate) async fn logo(&self, actor: &Actor, project_id: &str) -> AppResult<Logo> {
        let project_id = project_id.to_owned();
        access::read(&self.db, actor, move |connection, actor| {
            require_project(connection, actor, &project_id, Need::Read, false)?;
            connection
                .query_row(
                    "SELECT logo,logo_tag FROM offices WHERE project_id=?1 AND logo IS NOT NULL",
                    [&project_id],
                    |row| {
                        Ok(Logo {
                            png: row.get(0)?,
                            tag: row.get(1)?,
                        })
                    },
                )
                .optional()?
                .ok_or(AppError::NotFound { resource: "logo" })
        })
        .await
    }
}
