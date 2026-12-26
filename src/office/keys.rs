//! The Claude Code folders that report to an office: the one-time setup code,
//! the key it becomes, and whom a key acts for.
use rusqlite::{Connection, OptionalExtension, ToSql, Transaction, params};
use serde_json::json;
use uuid::Uuid;

use super::{
    OfficeService, SetupView,
    hub::Effect,
    kit,
    team::{Change, office_activity},
    view,
};
use crate::{
    AppError, AppResult,
    access::{Need, require_project},
    auth::{Actor, ActorSource, refresh_actor_connection, security_event, token, token_hash},
    clock::unix_now,
    command::Mutation,
};

/// How long a setup command works.
pub(super) const SETUP_SECONDS: i64 = 15 * 60;
/// Folders one office may have connected, setups included.
const CONNECTIONS_MAX: i64 = 40;
/// What a key starts with, so people and secret scanners know it.
const KEY_PREFIX: &str = "oloffice_";
/// How often the last use of a connection or a chat is written down.
pub(super) const SEEN_EVERY: i64 = 60;

/// SQL that holds while the person in `u` may let agents work on the board of
/// connection `c`'s project. A key is worth no more than its person's access
/// at that moment.
macro_rules! person_may_work {
    () => {
        "u.is_active=1 AND (u.is_admin=1 OR EXISTS(SELECT 1 FROM project_memberships m
         WHERE m.project_id=c.project_id AND m.user_id=u.id AND m.manage_board=1))"
    };
}

/// A connected folder, as its key names it, and the person who connected it.
#[derive(Clone, Debug)]
pub(super) struct Link {
    pub id: String,
    pub project_id: String,
    pub person_id: String,
    pub person: String,
    pub last_used_at: Option<i64>,
}

impl Link {
    pub(super) fn find(connection: &Connection, key_hash: &str) -> AppResult<Self> {
        connection
            .prepare_cached(concat!(
                "SELECT c.id,c.project_id,c.user_id,u.display_name,c.last_used_at
                 FROM office_connections c JOIN users u ON u.id=c.user_id
                 WHERE c.key_hash=?1 AND ",
                person_may_work!()
            ))?
            .query_row([key_hash], |row| {
                Ok(Self {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    person_id: row.get(2)?,
                    person: row.get(3)?,
                    last_used_at: row.get(4)?,
                })
            })
            .optional()?
            .ok_or(AppError::Unauthorized)
    }

    /// An agent of this office, for the writes it makes from a chat here.
    pub(super) fn actor(&self, agent: &super::model::Agent) -> Actor {
        Actor {
            user_id: agent.id.clone(),
            username: agent.handle.clone(),
            display_name: agent.name.clone(),
            is_admin: false,
            must_change_password: false,
            authenticated_at: 0,
            source: ActorSource::OfficeKey {
                connection_id: self.id.clone(),
            },
        }
    }
}

/// A setup command that still works.
struct Setup {
    id: String,
    project_id: String,
    person_id: String,
    project: String,
}

impl Setup {
    fn find(connection: &Connection, code_hash: &str, now: i64) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(concat!(
                "SELECT c.id,c.project_id,c.user_id,p.name FROM office_connections c
                 JOIN users u ON u.id=c.user_id JOIN projects p ON p.id=c.project_id
                 WHERE c.setup_hash=?1 AND c.setup_expires_at>?2 AND ",
                person_may_work!()
            ))?
            .query_row(params![code_hash, now], |row| {
                Ok(Self {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    person_id: row.get(2)?,
                    project: row.get(3)?,
                })
            })
            .optional()?)
    }
}

/// Refuses an agent whose connection is gone, whose person lost access, or
/// that left the office.
pub(crate) fn require_agent(
    connection: &Connection,
    connection_id: &str,
    agent_id: &str,
) -> AppResult<()> {
    let current: bool = connection
        .prepare_cached(concat!(
            "SELECT EXISTS(SELECT 1 FROM office_connections c JOIN users u ON u.id=c.user_id
             JOIN office_agents a ON a.project_id=c.project_id
             WHERE c.id=?1 AND c.key_hash IS NOT NULL AND a.user_id=?2 AND ",
            person_may_work!(),
            ")"
        ))?
        .query_row(params![connection_id, agent_id], |row| row.get(0))?;
    if current {
        Ok(())
    } else {
        Err(AppError::Unauthorized)
    }
}

impl OfficeService {
    /// Starts to connect a folder: a command that works once, for a while.
    pub async fn connect(&self, actor: &Actor, project_id: &str) -> AppResult<SetupView> {
        actor.require_browser()?;
        let code = token::random_token(24)?;
        let hash = token_hash(&code);
        let actor = actor.clone();
        let project_id = project_id.to_owned();
        let (id, expires_at) = self
            .db
            .transaction(move |tx| {
                let now = unix_now()?;
                refresh_actor_connection(tx, &actor)?;
                require_project(tx, &actor, &project_id, Need::Board, false)?;
                view::require_office(tx, &project_id)?;
                tx.execute(
                    "DELETE FROM office_connections WHERE project_id=?1 AND setup_expires_at<=?2",
                    params![project_id, now],
                )?;
                let count: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM office_connections WHERE project_id=?1",
                    [&project_id],
                    |row| row.get(0),
                )?;
                if count >= CONNECTIONS_MAX {
                    return Err(AppError::PreconditionFailed(
                        "disconnect a folder before you connect another".into(),
                    ));
                }
                let id = Uuid::now_v7().to_string();
                let expires_at = now + SETUP_SECONDS;
                tx.execute(
                    "INSERT INTO office_connections
                     (id,project_id,user_id,setup_hash,setup_expires_at,created_at)
                     VALUES (?1,?2,?3,?4,?5,?6)",
                    params![id, project_id, actor.user_id, hash, expires_at, now],
                )?;
                Ok((id, expires_at))
            })
            .await?;
        Ok(SetupView {
            id,
            command: format!("curl -fsS {}/api/office/setup/{code} | sh", self.base_url),
            expires_at,
        })
    }

    /// The script behind a setup command. Asking for it doesn't use the code
    /// up: the script does, when it needs the folder's key.
    pub(crate) async fn setup_script(&self, code: &str) -> AppResult<String> {
        let code_hash = token_hash(code);
        let setup = self
            .db
            .run(move |connection| Setup::find(connection, &code_hash, unix_now()?))
            .await?;
        Ok(match setup {
            Some(setup) => kit::script(&self.base_url, code, &setup.project),
            None => kit::EXPIRED.into(),
        })
    }

    /// Trades a setup code for the folder's key. The code works once. A folder
    /// that is connected again brings its old key, which ends with this.
    pub(crate) async fn set_up(&self, code: &str, old_key: Option<&str>) -> AppResult<String> {
        let code_hash = token_hash(code);
        let old_hash = old_key.map(token_hash);
        let key = format!("{KEY_PREFIX}{}", token::random_token(32)?);
        let key_hash = token_hash(&key);
        self.db
            .transaction(move |tx| {
                let now = unix_now()?;
                let setup = Setup::find(tx, &code_hash, now)?.ok_or(AppError::NotFound {
                    resource: "setup code",
                })?;
                tx.execute(
                    "UPDATE office_connections
                     SET setup_hash=NULL,setup_expires_at=NULL,key_hash=?1 WHERE id=?2",
                    params![key_hash, setup.id],
                )?;
                if let Some(old_hash) = old_hash {
                    replace(tx, &setup, &old_hash)?;
                }
                security_event(
                    tx,
                    &setup.person_id,
                    Some(&setup.person_id),
                    "office.connected",
                    json!({"projectId":setup.project_id,"connectionId":setup.id}),
                    now,
                )?;
                Ok(())
            })
            .await?;
        Ok(key)
    }

    pub(crate) async fn require_folder(&self, key: &str) -> AppResult<()> {
        let key_hash = token_hash(key);
        self.db
            .run(move |connection| Link::find(connection, &key_hash).map(|_| ()))
            .await
    }

    /// The setup script's last step names the folder it set up.
    pub(crate) async fn connected(&self, key: &str, name: &str) -> AppResult<()> {
        let key_hash = token_hash(key);
        let name = super::model::clean_line(name, 80);
        let project_id = self
            .db
            .transaction(move |tx| {
                let link = Link::find(tx, &key_hash)?;
                tx.execute(
                    "UPDATE office_connections SET name=?1,last_used_at=?2 WHERE id=?3",
                    params![name, unix_now()?, link.id],
                )?;
                Ok(link.project_id)
            })
            .await?;
        self.hub.apply(&project_id, vec![Effect::News], unix_now()?);
        Ok(())
    }
}

/// Moves the chats of a folder's older connection to its new one, so the folder
/// stands on the office page once.
fn replace(tx: &Transaction<'_>, setup: &Setup, old_hash: &str) -> AppResult<()> {
    let old: Option<String> = tx
        .query_row(
            "SELECT id FROM office_connections WHERE key_hash=?1 AND project_id=?2 AND user_id=?3",
            params![old_hash, setup.project_id, setup.person_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(old) = old {
        tx.execute(
            "UPDATE office_chats SET connection_id=?1 WHERE connection_id=?2",
            params![setup.id, old],
        )?;
        tx.execute("DELETE FROM office_connections WHERE id=?1", [old])?;
    }
    Ok(())
}

/// Deletes the connections `c` that `which` selects: their keys and setup
/// commands stop working, and their chats end with the agents at work for
/// them. Returns the chats.
fn end(
    tx: &Transaction<'_>,
    which: &str,
    parameters: &[&dyn ToSql],
    now: i64,
) -> AppResult<Vec<String>> {
    let chats = tx
        .prepare(&format!(
            "SELECT h.id FROM office_chats h JOIN office_connections c ON c.id=h.connection_id
             WHERE {which}"
        ))?
        .query_map(parameters, |row| row.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    for chat_id in &chats {
        super::runs::stop_open(tx, chat_id, now)?;
    }
    tx.execute(
        &format!("DELETE FROM office_connections AS c WHERE {which}"),
        parameters,
    )?;
    Ok(chats)
}

/// Ends the connections of a person, in a project, or both, for good: call it
/// with what ends their other access, so that getting it back revives none.
/// With neither, everyone's end. The live office finds out by itself.
pub(crate) fn end_connections(
    tx: &Transaction<'_>,
    person_id: Option<&str>,
    project_id: Option<&str>,
    now: i64,
) -> AppResult<()> {
    end(
        tx,
        "(?1 IS NULL OR c.user_id=?1) AND (?2 IS NULL OR c.project_id=?2)",
        &[&person_id, &project_id],
        now,
    )?;
    Ok(())
}

/// Those of `chats` whose key no longer works.
pub(super) fn ended(connection: &Connection, chats: Vec<String>) -> AppResult<Vec<String>> {
    let mut works = connection.prepare_cached(concat!(
        "SELECT EXISTS(SELECT 1 FROM office_chats h
         JOIN office_connections c ON c.id=h.connection_id JOIN users u ON u.id=c.user_id
         WHERE h.id=?1 AND ",
        person_may_work!(),
        ")"
    ))?;
    let mut ended = Vec::new();
    for chat_id in chats {
        if !works.query_row([&chat_id], |row| row.get::<_, bool>(0))? {
            ended.push(chat_id);
        }
    }
    Ok(ended)
}

/// Disconnects a folder. The person who connected it may do this, and anyone
/// who may change the office.
pub(super) fn disconnect(
    tx: &Transaction<'_>,
    actor: &Actor,
    connection_id: &str,
    now: i64,
) -> AppResult<Change> {
    let (project_id, person_id): (String, String) = tx
        .query_row(
            "SELECT project_id,user_id FROM office_connections WHERE id=?1",
            [connection_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(AppError::NotFound {
            resource: "office connection",
        })?;
    if person_id != actor.user_id {
        require_project(tx, actor, &project_id, Need::Board, false)?;
    }
    let mut effects: Vec<_> = end(tx, "c.id=?1", &[&connection_id], now)?
        .into_iter()
        .map(|chat_id| Effect::Gone { chat_id })
        .collect();
    security_event(
        tx,
        &person_id,
        Some(&actor.user_id),
        "office.disconnected",
        json!({"projectId":project_id,"connectionId":connection_id}),
        now,
    )?;
    effects.push(Effect::News);
    let entity = json!({
        "entityType":"officeConnection", "id":connection_id, "projectId":project_id, "deleted":true,
    });
    let event = office_activity(tx, actor, &project_id, "office.disconnected", now)?;
    Ok(Change {
        mutation: Mutation::one(entity, event, "officeConnection", connection_id),
        project_id,
        effects,
    })
}
