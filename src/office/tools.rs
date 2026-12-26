//! The office's own tools for agents: tasks and talk with other teams. An
//! answer is one short line where it can be, because every word of it costs
//! tokens.
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use schemars::JsonSchema;
use serde::Deserialize;

use super::{
    OfficeService,
    hooks::open_tasks,
    hub::Effect,
    keys::Link,
    model::{Agent, clean, shorten},
    orders, runs,
    runs::Task,
};
use crate::{
    AppError, AppResult,
    auth::token_hash,
    clock::unix_now,
    domain::{BLOCK_REASON_MAX, TaskBlock, TaskStatus, TaskUnblock, block_task, unblock_task},
    matching::fold,
};

/// Open tasks one answer lists.
const LISTED_TASKS: i64 = 40;
/// Comments shown with a task, the latest ones, and how much of each.
const SHOWN_COMMENTS: i64 = 3;
const COMMENT_CHARS: usize = 600;
/// How often teams may talk without a new order. Each message starts a turn of
/// the other team's chat, so two teams that thank each other would never stop.
const TALKS_MAX: i64 = 12;

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewTask {
    /// One line: the result wanted.
    pub title: String,
    /// What the agent needs to know to do it.
    #[serde(default)]
    pub details: Option<String>,
    /// Agent's name.
    #[serde(default)]
    pub to: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NewStatus {
    Planning,
    InProgress,
    InReview,
    Done,
    Blocked,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct TaskChange {
    /// Such as #12.
    pub task: String,
    #[serde(default)]
    pub status: Option<NewStatus>,
    /// Agent's name.
    #[serde(default)]
    pub to: Option<String>,
    /// A comment, or why it is blocked.
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct WhichTask {
    /// Such as #12. Without it: all open tasks.
    #[serde(default)]
    pub task: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Talk {
    /// Team's name.
    pub team: String,
    pub text: String,
}

impl OfficeService {
    pub(crate) async fn create_task(
        &self,
        key: &str,
        call_id: Option<&str>,
        input: NewTask,
    ) -> AppResult<String> {
        self.act(key, call_id, move |tx, link, agent, now| {
            let to = match input.to.as_deref() {
                Some(name) => Some(agent_named(tx, link, name)?),
                None => None,
            };
            let task = runs::new_task(
                tx,
                &link.actor(agent),
                &link.project_id,
                &input.title,
                input.details.as_deref().unwrap_or_default(),
                to.as_ref(),
                now,
            )?;
            let to = to.map(|to| format!(" for {}", to.name));
            let answer = format!("Created #{}{}.", task.number, to.unwrap_or_default());
            Ok((answer, vec![Effect::News]))
        })
        .await
    }

    pub(crate) async fn change_task(
        &self,
        key: &str,
        call_id: Option<&str>,
        input: TaskChange,
    ) -> AppResult<String> {
        self.act(key, call_id, move |tx, link, agent, now| {
            let mut task = task_named(tx, link, &input.task)?;
            let actor = link.actor(agent);
            let note = clean(
                input.note.as_deref().unwrap_or_default(),
                orders::MESSAGE_MAX,
            );
            let mut done = Vec::new();
            if let Some(name) = input.to.as_deref() {
                let to = agent_named(tx, link, name)?;
                runs::assign(tx, &actor, &mut task, &to.id, now)?;
                done.push(format!("is for {}", to.name));
            }
            if let Some(status) = input.status {
                set_status(tx, &actor, &mut task, status, &note, now)?;
                done.push(match status {
                    NewStatus::Planning => "is in planning".into(),
                    NewStatus::InProgress => "is in progress".into(),
                    NewStatus::InReview => "is in review".into(),
                    NewStatus::Done => "is done".into(),
                    NewStatus::Blocked => "is blocked".into(),
                });
            }
            // A block keeps its reason itself.
            if !note.is_empty() && input.status != Some(NewStatus::Blocked) {
                runs::comment(tx, &actor, &task.id, &note, now)?;
                done.push("has your note".into());
            }
            if done.is_empty() {
                return Err(AppError::validation("status", "say what to change"));
            }
            let answer = format!("#{} {}.", task.number, done.join(" and "));
            Ok((answer, vec![Effect::News]))
        })
        .await
    }

    pub(crate) async fn tasks(&self, key: &str, input: WhichTask) -> AppResult<String> {
        let key_hash = token_hash(key);
        self.db
            .snapshot(move |connection| {
                let link = Link::find(connection, &key_hash)?;
                match input.task.as_deref().filter(|task| !task.trim().is_empty()) {
                    Some(task) => {
                        let task = task_named(connection, &link, task)?;
                        describe(connection, &task)
                    }
                    None => Ok(open_tasks(connection, &link.project_id, LISTED_TASKS)?
                        .trim_start()
                        .to_owned()),
                }
            })
            .await
    }

    pub(crate) async fn tell(
        &self,
        key: &str,
        call_id: Option<&str>,
        input: Talk,
    ) -> AppResult<String> {
        self.act(key, call_id, move |tx, link, agent, now| {
            let team_id = team_named(tx, link, &input.team)?;
            if team_id == agent.team_id {
                return Err(AppError::validation("team", "is your own team"));
            }
            crate::text::exact(input.text.trim(), "text", orders::MESSAGE_MAX)?;
            let talks: i64 = tx.query_row(
                "SELECT COUNT(*) FROM office_messages WHERE project_id=?1 AND person_id=?2
                 AND kind='talk' AND id>COALESCE((SELECT MAX(id) FROM office_messages
                    WHERE project_id=?1 AND person_id=?2 AND kind='order'),'')",
                [&link.project_id, &link.person_id],
                |row| row.get(0),
            )?;
            if talks >= TALKS_MAX {
                return Err(AppError::PreconditionFailed(format!(
                    "the teams have talked {TALKS_MAX} times since the last order; \
                     ask {} before you go on",
                    link.person
                )));
            }
            let (to, effects) = orders::tell(tx, link, agent, &team_id, &input.text, now)?;
            let here: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM office_chats c
                    JOIN office_connections o ON o.id=c.connection_id
                    WHERE c.team_id=?1 AND c.ended_at IS NULL AND o.user_id=?2)",
                [&team_id, &link.person_id],
                |row| row.get(0),
            )?;
            let answer = if here {
                format!("Told {}. An answer comes by itself.", to.name)
            } else {
                format!(
                    "{} has no chat now. It reads this when one starts with /office {}.",
                    input.team.trim(),
                    input.team.trim()
                )
            };
            Ok((answer, effects))
        })
        .await
    }

    /// Does what an agent asked for, as the agent whose call it is.
    async fn act(
        &self,
        key: &str,
        call_id: Option<&str>,
        work: impl FnOnce(&Transaction<'_>, &Link, &Agent, i64) -> AppResult<(String, Vec<Effect>)>
        + Send
        + 'static,
    ) -> AppResult<String> {
        let key_hash = token_hash(key);
        let hub = self.hub.clone();
        let call_id = call_id.map(str::to_owned);
        let (project_id, answer, effects, now) = self
            .db
            .transaction(move |tx| {
                let now = unix_now()?;
                let link = Link::find(tx, &key_hash)?;
                let caller = call_id
                    .and_then(|call_id| hub.floor(&link.project_id).caller(&call_id))
                    .and_then(|agent_id| Agent::find(tx, &agent_id).ok())
                    .filter(|agent| agent.project_id == link.project_id);
                let agent = match caller {
                    Some(agent) => agent,
                    None => lead_of(tx, &link)?,
                };
                let (answer, effects) = work(tx, &link, &agent, now)?;
                Ok((link.project_id, answer, effects, now))
            })
            .await?;
        self.hub.apply(&project_id, effects, now);
        Ok(answer)
    }
}

/// The lead of the team that the folder's latest chat leads, or the project
/// manager.
fn lead_of(connection: &Connection, link: &Link) -> AppResult<Agent> {
    let team_id: Option<String> = connection
        .query_row(
            "SELECT team_id FROM office_chats
             WHERE connection_id=?1 AND team_id IS NOT NULL AND ended_at IS NULL
             ORDER BY last_seen_at DESC LIMIT 1",
            [&link.id],
            |row| row.get(0),
        )
        .optional()?;
    Agent::lead(connection, &link.project_id, team_id.as_deref())
}

/// The agent an answer or an order names, by name or by handle.
fn agent_named(connection: &Connection, link: &Link, name: &str) -> AppResult<Agent> {
    let agents = Agent::all(connection, &link.project_id)?;
    let wanted = fold(name.trim().trim_start_matches('@'));
    agents
        .iter()
        .find(|agent| fold(&agent.name) == wanted || agent.handle == wanted)
        .cloned()
        .ok_or_else(|| {
            let names: Vec<&str> = agents.iter().map(|agent| agent.name.as_str()).collect();
            AppError::validation("to", format!("is one of {}", names.join(", ")))
        })
}

fn team_named(connection: &Connection, link: &Link, name: &str) -> AppResult<String> {
    let teams = connection
        .prepare_cached("SELECT id,name FROM office_teams WHERE project_id=?1 ORDER BY position")?
        .query_map([&link.project_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<(String, String)>, _>>()?;
    let wanted = fold(name.trim());
    match teams.iter().find(|(_, name)| fold(name) == wanted) {
        Some((id, _)) => Ok(id.clone()),
        None => {
            let names: Vec<&str> = teams.iter().map(|(_, name)| name.as_str()).collect();
            Err(AppError::validation(
                "team",
                format!("is one of {}", names.join(", ")),
            ))
        }
    }
}

fn task_named(connection: &Connection, link: &Link, name: &str) -> AppResult<Task> {
    let prefix = runs::task_prefix(connection, &link.project_id)?;
    let number = runs::leading_number(name, &prefix)
        .map(|(number, _)| number)
        .or_else(|| name.trim().parse().ok())
        .ok_or_else(|| AppError::validation("task", "is a number such as #12"))?;
    Task::numbered(connection, &link.project_id, number)?
        .ok_or_else(|| AppError::validation("task", format!("#{number} is not in this project")))
}

fn set_status(
    tx: &Transaction<'_>,
    actor: &crate::auth::Actor,
    task: &mut Task,
    status: NewStatus,
    note: &str,
    now: i64,
) -> AppResult<()> {
    if status == NewStatus::Blocked {
        if task.blocked {
            return Err(AppError::PreconditionFailed("it is blocked already".into()));
        }
        let block = TaskBlock {
            task_id: task.id.clone(),
            reason: clean(note, BLOCK_REASON_MAX),
            mentions: Vec::new(),
        };
        if block.reason.is_empty() {
            return Err(AppError::validation("note", "says why it is blocked"));
        }
        block_task(tx, actor, block, task.revision, now)?;
    } else if task.blocked {
        let unblock = TaskUnblock {
            task_id: task.id.clone(),
            resolution: None,
        };
        let complete = status == NewStatus::Done;
        unblock_task(tx, actor, unblock, task.revision, complete, now)?;
    }
    *task = Task::find(tx, &task.id)?;
    let status = match status {
        NewStatus::Planning => TaskStatus::Planning,
        NewStatus::InProgress => TaskStatus::InProgress,
        NewStatus::InReview => TaskStatus::InReview,
        NewStatus::Done => TaskStatus::Done,
        NewStatus::Blocked => return Ok(()),
    };
    runs::move_to(tx, actor, task, status, now)
}

/// One task with what it takes to go on with it.
fn describe(connection: &Connection, task: &Task) -> AppResult<String> {
    let people: Option<String> = connection.query_row(
        "SELECT group_concat(u.display_name,', ') FROM task_assignees a
         JOIN users u ON u.id=a.user_id WHERE a.task_id=?1",
        [&task.id],
        |row| row.get(0),
    )?;
    let mut words = format!(
        "#{} {} ({}{}{})",
        task.number,
        task.title,
        task.status.replace('_', " "),
        if task.blocked { ", blocked" } else { "" },
        people
            .map(|people| format!(", {people}"))
            .unwrap_or_default(),
    );
    if !task.description.is_empty() {
        words.push('\n');
        words.push_str(&task.description);
    }
    let mut steps = connection.prepare_cached(
        "SELECT title,done FROM task_checklist_items WHERE task_id=?1 ORDER BY position",
    )?;
    let mut rows = steps.query([&task.id])?;
    while let Some(row) = rows.next()? {
        let (title, done): (String, bool) = (row.get(0)?, row.get(1)?);
        words.push_str(if done { "\n- [x] " } else { "\n- [ ] " });
        words.push_str(&title);
    }
    let mut comments = connection
        .prepare_cached(
            "SELECT u.display_name,c.content FROM comments c JOIN users u ON u.id=c.author_id
             WHERE c.task_id=?1 AND c.deleted_at IS NULL
             ORDER BY c.created_at DESC,c.id DESC LIMIT ?2",
        )?
        .query_map(params![task.id, SHOWN_COMMENTS], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<Result<Vec<(String, String)>, _>>()?;
    comments.reverse();
    for (name, comment) in comments {
        words.push_str(&format!("\n{name}: {}", shorten(&comment, COMMENT_CHARS)));
    }
    Ok(words)
}
