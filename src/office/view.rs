//! What the office page reads: the office with its teams, agents, work,
//! connected folders and latest messages.
use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::value::RawValue;

use super::{OfficeService, logo::logo_url};
use crate::{
    AppError, AppResult,
    access::{self, Need, require_project},
    auth::Actor,
    clock::unix_now,
    domain::day_start,
};

/// Open tasks on the office's wall and in its lists.
const OPEN_TASKS: i64 = 160;
/// Finished tasks shown beside them, and for how long.
const DONE_TASKS: i64 = 40;
const DONE_SECONDS: i64 = 14 * 24 * 60 * 60;
/// Pieces of work and messages the page starts with, the latest ones.
const RUNS: i64 = 80;
const MESSAGES: i64 = 40;

/// The office page of a project. `office` is null until someone opens one.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficePage {
    pub can_manage: bool,
    /// Whether an office can open now, or the project first needs a track
    /// from someone who manages its roadmap.
    pub can_open: bool,
    pub office: Option<OfficeView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeView {
    pub project_id: String,
    pub accent: String,
    pub logo_url: Option<String>,
    pub revision: i64,
    /// In the order of their rooms. The first one's lead is the project
    /// manager.
    pub teams: Vec<TeamView>,
    /// Team by team, leads first.
    pub agents: Vec<AgentView>,
    pub tasks: Vec<OfficeTask>,
    /// The latest pieces of work, newest first.
    pub runs: Vec<RunView>,
    pub connections: Vec<ConnectionView>,
    /// The latest messages, oldest first.
    pub messages: Vec<MessageView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamView {
    pub id: String,
    pub name: String,
    pub revision: i64,
    /// The person whose Claude Code chat leads the team now. Only this
    /// person's orders reach it.
    pub chat: Option<TeamChat>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamChat {
    pub person_id: String,
    pub person: String,
    pub connection_id: String,
    pub last_seen_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentView {
    pub id: String,
    pub team_id: String,
    pub lead: bool,
    pub name: String,
    pub handle: String,
    pub role: String,
    pub kind: String,
    pub brief: String,
    pub color: String,
    pub look: Box<RawValue>,
    pub model: Option<String>,
    pub revision: i64,
    pub runs_today: i64,
    pub tokens_today: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeTask {
    pub id: String,
    pub key: String,
    pub number: i64,
    pub title: String,
    pub status: String,
    pub blocked: bool,
    pub assignee_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    pub id: String,
    pub agent_id: String,
    pub task_id: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub outcome: Option<String>,
    pub tokens: Option<i64>,
}

/// A folder whose Claude Code reports to the office, or a setup command that
/// nobody has run yet.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionView {
    pub id: String,
    pub name: String,
    pub person_id: String,
    pub person: String,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
    /// When an unused setup command stops working.
    pub setup_expires_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    /// `order`, `answer` or `talk`.
    pub kind: String,
    pub author_id: String,
    pub author: String,
    /// The person whose chat takes it.
    pub person_id: String,
    pub team_id: String,
    pub agent_id: Option<String>,
    pub body: String,
    pub created_at: i64,
    /// When the team's chat took it. Until then it can be cancelled.
    pub taken_at: Option<i64>,
}

/// A command that connects a folder. It works once.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupView {
    pub id: String,
    pub command: String,
    pub expires_at: i64,
}

pub(super) fn office_revision(connection: &Connection, project_id: &str) -> AppResult<Option<i64>> {
    Ok(connection
        .prepare_cached("SELECT revision FROM offices WHERE project_id=?1")?
        .query_row([project_id], |row| row.get(0))
        .optional()?)
}

pub(super) fn require_office(connection: &Connection, project_id: &str) -> AppResult<()> {
    office_revision(connection, project_id)?
        .map(|_| ())
        .ok_or(AppError::NotFound { resource: "office" })
}

impl OfficeService {
    pub async fn page(&self, actor: &Actor, project_id: &str) -> AppResult<OfficePage> {
        let project_id = project_id.to_owned();
        let time_zone = self.time_zone.clone();
        access::read(&self.db, actor, move |connection, actor| {
            require_project(connection, actor, &project_id, Need::Read, false)?;
            let may = |need| require_project(connection, actor, &project_id, need, false).is_ok();
            let can_manage = may(Need::Board);
            let now = unix_now()?;
            Ok(OfficePage {
                can_manage,
                can_open: can_manage
                    && (may(Need::Roadmap)
                        || super::team::first_track(connection, &project_id)?.is_some()),
                office: office(connection, &project_id, now, day_start(&time_zone, now)?)?,
            })
        })
        .await
    }
}

fn office(
    connection: &Connection,
    project_id: &str,
    now: i64,
    today: i64,
) -> AppResult<Option<OfficeView>> {
    let head: Option<(String, Option<String>, i64)> = connection
        .prepare_cached("SELECT accent,logo_tag,revision FROM offices WHERE project_id=?1")?
        .query_row([project_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    let Some((accent, logo_tag, revision)) = head else {
        return Ok(None);
    };
    Ok(Some(OfficeView {
        project_id: project_id.to_owned(),
        accent,
        logo_url: logo_tag.map(|tag| logo_url(project_id, &tag)),
        revision,
        teams: teams(connection, project_id)?,
        agents: agents(connection, project_id, today)?,
        tasks: tasks(connection, project_id, now)?,
        runs: runs(connection, project_id)?,
        connections: connections(connection, project_id, now)?,
        messages: messages(connection, project_id)?,
    }))
}

fn teams(connection: &Connection, project_id: &str) -> AppResult<Vec<TeamView>> {
    Ok(connection
        .prepare_cached(
            "SELECT t.id,t.name,t.revision,u.id,u.display_name,c.connection_id,c.last_seen_at
             FROM office_teams t
             LEFT JOIN office_chats c ON c.team_id=t.id AND c.ended_at IS NULL
             LEFT JOIN office_connections o ON o.id=c.connection_id
             LEFT JOIN users u ON u.id=o.user_id
             WHERE t.project_id=?1 ORDER BY t.position",
        )?
        .query_map([project_id], |row| {
            let person: Option<String> = row.get(3)?;
            Ok(TeamView {
                id: row.get(0)?,
                name: row.get(1)?,
                revision: row.get(2)?,
                chat: match person {
                    Some(person_id) => Some(TeamChat {
                        person_id,
                        person: row.get(4)?,
                        connection_id: row.get(5)?,
                        last_seen_at: row.get(6)?,
                    }),
                    None => None,
                },
            })
        })?
        .collect::<Result<_, _>>()?)
}

fn agents(connection: &Connection, project_id: &str, today: i64) -> AppResult<Vec<AgentView>> {
    let mut used: HashMap<String, (i64, i64)> = connection
        .prepare_cached(
            "SELECT agent_id,COUNT(*),COALESCE(SUM(tokens),0) FROM office_runs
             WHERE project_id=?1 AND started_at>=?2 GROUP BY agent_id",
        )?
        .query_map(params![project_id, today], |row| {
            Ok((row.get(0)?, (row.get(1)?, row.get(2)?)))
        })?
        .collect::<Result<_, _>>()?;
    let mut statement = connection.prepare_cached(
        "SELECT a.user_id,a.team_id,a.seat=0,u.display_name,a.handle,a.role,a.kind,a.brief,
                a.color,a.look_json,a.model,a.revision
         FROM office_agents a JOIN users u ON u.id=a.user_id
         JOIN office_teams t ON t.id=a.team_id
         WHERE a.project_id=?1 ORDER BY t.position,a.seat",
    )?;
    let mut rows = statement.query([project_id])?;
    let mut agents = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let (runs_today, tokens_today) = used.remove(&id).unwrap_or_default();
        agents.push(AgentView {
            id,
            team_id: row.get(1)?,
            lead: row.get(2)?,
            name: row.get(3)?,
            handle: row.get(4)?,
            role: row.get(5)?,
            kind: row.get(6)?,
            brief: row.get(7)?,
            color: row.get(8)?,
            look: RawValue::from_string(row.get(9)?)
                .map_err(|error| AppError::internal(format!("stored look: {error}")))?,
            model: row.get(10)?,
            revision: row.get(11)?,
            runs_today,
            tokens_today,
        });
    }
    Ok(agents)
}

/// The columns of an `OfficeTask`, of `tasks t`.
macro_rules! task_columns {
    () => {
        "t.id,t.task_key,t.task_number,t.title,t.status,
         EXISTS(SELECT 1 FROM task_blocks b WHERE b.task_id=t.id AND b.resolved_at IS NULL),
         (SELECT group_concat(a.user_id) FROM task_assignees a WHERE a.task_id=t.id)"
    };
}

const OPEN_TASKS_SQL: &str = concat!(
    "SELECT ",
    task_columns!(),
    " FROM tasks t WHERE t.project_id=?1 AND t.deleted_at IS NULL AND t.status=?2
      ORDER BY t.position LIMIT ?3"
);
const DONE_TASKS_SQL: &str = concat!(
    "SELECT ",
    task_columns!(),
    " FROM tasks t WHERE t.project_id=?1 AND t.deleted_at IS NULL AND t.status='done'
        AND t.completed_at>=?2
      ORDER BY t.completed_at DESC,t.completion_order DESC,t.id DESC LIMIT ?3"
);

fn tasks(connection: &Connection, project_id: &str, now: i64) -> AppResult<Vec<OfficeTask>> {
    let task = |row: &rusqlite::Row<'_>| {
        let assignees: Option<String> = row.get(6)?;
        Ok(OfficeTask {
            id: row.get(0)?,
            key: row.get(1)?,
            number: row.get(2)?,
            title: row.get(3)?,
            status: row.get(4)?,
            blocked: row.get(5)?,
            assignee_ids: assignees
                .iter()
                .flat_map(|ids| ids.split(','))
                .map(str::to_owned)
                .collect(),
        })
    };
    let mut tasks = Vec::new();
    let mut open = connection.prepare_cached(OPEN_TASKS_SQL)?;
    // What is being worked on comes first, so a long backlog never hides it.
    for status in ["in_progress", "in_review", "planning"] {
        let room = OPEN_TASKS - tasks.len() as i64;
        for row in open.query_map(params![project_id, status, room], task)? {
            tasks.push(row?);
        }
    }
    let since = now - DONE_SECONDS;
    let mut done = connection.prepare_cached(DONE_TASKS_SQL)?;
    for row in done.query_map(params![project_id, since, DONE_TASKS], task)? {
        tasks.push(row?);
    }
    Ok(tasks)
}

fn runs(connection: &Connection, project_id: &str) -> AppResult<Vec<RunView>> {
    Ok(connection
        .prepare_cached(
            "SELECT id,agent_id,task_id,started_at,ended_at,outcome,tokens FROM office_runs
             WHERE project_id=?1 ORDER BY started_at DESC LIMIT ?2",
        )?
        .query_map(params![project_id, RUNS], |row| {
            Ok(RunView {
                id: row.get(0)?,
                agent_id: row.get(1)?,
                task_id: row.get(2)?,
                started_at: row.get(3)?,
                ended_at: row.get(4)?,
                outcome: row.get(5)?,
                tokens: row.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

fn connections(
    connection: &Connection,
    project_id: &str,
    now: i64,
) -> AppResult<Vec<ConnectionView>> {
    Ok(connection
        .prepare_cached(
            "SELECT c.id,c.name,u.id,u.display_name,c.created_at,c.last_used_at,c.setup_expires_at
             FROM office_connections c JOIN users u ON u.id=c.user_id
             WHERE c.project_id=?1 AND (c.setup_expires_at IS NULL OR c.setup_expires_at>?2)
             ORDER BY c.created_at,c.id",
        )?
        .query_map(params![project_id, now], |row| {
            Ok(ConnectionView {
                id: row.get(0)?,
                name: row.get(1)?,
                person_id: row.get(2)?,
                person: row.get(3)?,
                created_at: row.get(4)?,
                last_used_at: row.get(5)?,
                setup_expires_at: row.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

fn messages(connection: &Connection, project_id: &str) -> AppResult<Vec<MessageView>> {
    let mut messages = connection
        .prepare_cached(
            "SELECT m.id,m.kind,m.author_id,u.display_name,m.person_id,m.team_id,m.agent_id,m.body,
                    m.created_at,m.taken_at
             FROM office_messages m JOIN users u ON u.id=m.author_id
             WHERE m.project_id=?1 ORDER BY m.id DESC LIMIT ?2",
        )?
        .query_map(params![project_id, MESSAGES], |row| {
            Ok(MessageView {
                id: row.get(0)?,
                kind: row.get(1)?,
                author_id: row.get(2)?,
                author: row.get(3)?,
                person_id: row.get(4)?,
                team_id: row.get(5)?,
                agent_id: row.get(6)?,
                body: row.get(7)?,
                created_at: row.get(8)?,
                taken_at: row.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    messages.reverse();
    Ok(messages)
}
