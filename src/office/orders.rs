//! What is said in an office: a person's orders to a team, the team's answers
//! and talk between teams, and how a waiting chat gets them.
use std::time::Duration;

use rusqlite::{OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::json;
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use super::{
    OfficeService,
    hub::{Effect, Moment, Turn},
    keys::Link,
    model::{Agent, aloud, clean},
    team::{Change, office_activity},
    view,
};
use crate::{
    AppError, AppResult,
    access::{Need, require_project},
    auth::{Actor, token_hash},
    clock::unix_now,
    command::Mutation,
    text,
};

/// The longest order, answer or message between teams.
pub(super) const MESSAGE_MAX: usize = 4_000;
/// Orders that may wait for one team at once.
const WAITING_MAX: i64 = 20;
/// The most characters one turn of a chat gets, below what Claude Code takes
/// from a hook. The rest follows with the next turn.
pub(super) const HANDOUT_MAX: usize = 9_000;
/// How long a waiting chat's request stays open. It is shorter than the time
/// after which proxies give up.
const WAIT: Duration = Duration::from_secs(50);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NewOrder {
    project_id: String,
    /// The team it is for. Without one, the project manager's.
    #[serde(default)]
    team_id: Option<String>,
    /// The agent of the team who should do it, when the person picked one.
    #[serde(default)]
    agent_id: Option<String>,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cancel {
    message_id: String,
}

/// What a chat that waits for an order gets.
pub(crate) enum Waited {
    /// Something to do, for the chat's next turn.
    Order(String),
    /// Nothing yet: ask again.
    Nothing,
    /// This chat gets no orders: it leads no team, or a newer waiter took
    /// over.
    Stop,
}

/// Leaves an order for a team. A waiting chat takes it at once, and a busy one
/// when it has finished.
pub(super) fn order(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: NewOrder,
    now: i64,
) -> AppResult<Change> {
    let project_id = &input.project_id;
    require_project(tx, actor, project_id, Need::Board, false)?;
    view::require_office(tx, project_id)?;
    let body = text::exact(input.text.trim(), "text", MESSAGE_MAX)?;
    let agent = match &input.agent_id {
        Some(id) => Some(Agent::find(tx, id)?),
        None => None,
    };
    let team_id = match (&input.team_id, &agent) {
        (Some(team_id), _) => team_id.clone(),
        (None, Some(agent)) => agent.team_id.clone(),
        (None, None) => Agent::lead(tx, project_id, None)?.team_id,
    };
    let lead = Agent::lead(tx, project_id, Some(&team_id))?;
    if agent.as_ref().is_some_and(|agent| agent.team_id != team_id) {
        return Err(AppError::validation("agentId", "is not in this team"));
    }
    let waiting: i64 = tx.query_row(
        "SELECT COUNT(*) FROM office_messages WHERE team_id=?1 AND person_id=?2 AND taken_at IS NULL",
        params![team_id, actor.user_id],
        |row| row.get(0),
    )?;
    if waiting >= WAITING_MAX {
        return Err(AppError::PreconditionFailed(
            "too many orders wait for this team; cancel some or let it catch up".into(),
        ));
    }
    let id = say(
        tx,
        Said {
            project_id,
            kind: "order",
            author_id: &actor.user_id,
            person_id: &actor.user_id,
            team_id: &team_id,
            // An order for the lead is an order for the team.
            agent_id: agent
                .filter(|agent| agent.id != lead.id)
                .map(|agent| agent.id)
                .as_deref(),
            body: &body,
            taken: false,
        },
        now,
    )?;
    let entity = json!({"entityType":"officeMessage", "id":id, "projectId":project_id});
    let event = office_activity(tx, actor, project_id, "office.ordered", now)?;
    Ok(Change {
        mutation: Mutation::one(entity, event, "officeMessage", &id),
        project_id: project_id.clone(),
        effects: vec![Effect::News, Effect::Call],
    })
}

/// Takes back an order that no chat has taken yet. The person who gave it may
/// do this.
pub(super) fn cancel(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: Cancel,
    now: i64,
) -> AppResult<Change> {
    let found: Option<(String, Option<i64>)> = tx
        .query_row(
            "SELECT project_id,taken_at FROM office_messages
             WHERE id=?1 AND kind='order' AND author_id=?2",
            params![input.message_id, actor.user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (project_id, taken_at) = found.ok_or(AppError::NotFound { resource: "order" })?;
    require_project(tx, actor, &project_id, Need::Read, false)?;
    if taken_at.is_some() {
        return Err(AppError::PreconditionFailed(
            "the team has already taken this order".into(),
        ));
    }
    tx.execute(
        "DELETE FROM office_messages WHERE id=?1",
        [&input.message_id],
    )?;
    let entity = json!({
        "entityType":"officeMessage", "id":input.message_id, "projectId":project_id, "deleted":true,
    });
    let event = office_activity(tx, actor, &project_id, "office.order_cancelled", now)?;
    Ok(Change {
        mutation: Mutation::one(entity, event, "officeMessage", &input.message_id),
        project_id,
        effects: vec![Effect::News],
    })
}

/// Something said in the office.
pub(super) struct Said<'a> {
    pub project_id: &'a str,
    pub kind: &'static str,
    pub author_id: &'a str,
    pub person_id: &'a str,
    pub team_id: &'a str,
    pub agent_id: Option<&'a str>,
    pub body: &'a str,
    /// Whether the chat it is for has it already.
    pub taken: bool,
}

pub(super) fn say(tx: &Transaction<'_>, said: Said<'_>, now: i64) -> AppResult<String> {
    let id = Uuid::now_v7().to_string();
    tx.prepare_cached(
        "INSERT INTO office_messages
         (id,project_id,kind,author_id,person_id,team_id,agent_id,body,created_at,taken_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
    )?
    .execute(params![
        id,
        said.project_id,
        said.kind,
        said.author_id,
        said.person_id,
        said.team_id,
        said.agent_id,
        said.body,
        now,
        said.taken.then_some(now)
    ])?;
    Ok(id)
}

/// Takes the words that wait for a team, for its chat's next turn: what the
/// person ordered and what other teams said, up to `room` characters. Returns
/// nothing when none wait.
pub(super) fn take(
    tx: &Transaction<'_>,
    link: &Link,
    team_id: &str,
    room: usize,
    now: i64,
) -> AppResult<Option<String>> {
    struct Waiting {
        id: String,
        kind: String,
        author_id: String,
        body: String,
        agent: Option<String>,
    }
    let waiting = tx
        .prepare_cached(
            "SELECT m.id,m.kind,m.author_id,m.body,u.display_name FROM office_messages m
             LEFT JOIN users u ON u.id=m.agent_id
             WHERE m.team_id=?1 AND m.person_id=?2 AND m.taken_at IS NULL ORDER BY m.id",
        )?
        .query_map(params![team_id, link.person_id], |row| {
            Ok(Waiting {
                id: row.get(0)?,
                kind: row.get(1)?,
                author_id: row.get(2)?,
                body: row.get(3)?,
                agent: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut parts: Vec<String> = Vec::new();
    let mut length = 0;
    for message in waiting {
        let part = if message.kind == "talk" {
            format!(
                "Message from {}: {}",
                speaker(tx, &message.author_id)?,
                message.body
            )
        } else {
            let agent = message.agent.map(|name| format!(" for {name}"));
            format!(
                "Office order from {}{}: {}",
                link.person,
                agent.unwrap_or_default(),
                message.body
            )
        };
        length += part.chars().count();
        if length > room {
            break;
        }
        parts.push(part);
        tx.prepare_cached("UPDATE office_messages SET taken_at=?1 WHERE id=?2")?
            .execute(params![now, message.id])?;
    }
    Ok((!parts.is_empty()).then(|| parts.join("\n\n")))
}

/// Who said something to another team, such as `Kamila, lead of Marketing`.
fn speaker(tx: &Transaction<'_>, agent_id: &str) -> AppResult<String> {
    let found: Option<(String, bool, String)> = tx
        .prepare_cached(
            "SELECT u.display_name,a.seat=0,t.name FROM users u
             JOIN office_agents a ON a.user_id=u.id JOIN office_teams t ON t.id=a.team_id
             WHERE u.id=?1",
        )?
        .query_row([agent_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .optional()?;
    Ok(match found {
        Some((name, true, team)) => format!("{name}, lead of {team}"),
        Some((name, false, team)) => format!("{name} of {team}"),
        None => "an agent who left the office".into(),
    })
}

/// Tells another team something for this person's chat with it. Returns the
/// lead it goes to.
pub(super) fn tell(
    tx: &Transaction<'_>,
    link: &Link,
    from: &Agent,
    team_id: &str,
    words: &str,
    now: i64,
) -> AppResult<(Agent, Vec<Effect>)> {
    let to = Agent::lead(tx, &link.project_id, Some(team_id))?;
    let body = clean(words, MESSAGE_MAX);
    say(
        tx,
        Said {
            project_id: &link.project_id,
            kind: "talk",
            author_id: &from.id,
            person_id: &link.person_id,
            team_id,
            agent_id: None,
            body: &body,
            taken: false,
        },
        now,
    )?;
    let effects = vec![
        Effect::Show(Moment::Visit {
            from: from.id.clone(),
            to: to.id.clone(),
            text: aloud(words),
        }),
        Effect::News,
        Effect::Call,
    ];
    Ok((to, effects))
}

impl OfficeService {
    /// Waits until the chat has something to do. The chat's waiter calls this
    /// again and again while the chat is idle, which costs no tokens.
    pub(crate) async fn wait(
        &self,
        key: &str,
        session_id: &str,
        waiter: &str,
    ) -> AppResult<Waited> {
        let key_hash = token_hash(key);
        let deadline = Instant::now() + WAIT;
        let mut stopping = self.stopping.clone();
        loop {
            let hash = key_hash.clone();
            let session = session_id.to_owned();
            // Reads the chat anew each time: it may have lost its team.
            let (link, chat) = self
                .db
                .snapshot(move |connection| {
                    let link = Link::find(connection, &hash)?;
                    let chat = leading_chat(connection, &link.id, &session)?;
                    Ok((link, chat))
                })
                .await?;
            let Some((chat_id, team_id)) = chat else {
                return Ok(Waited::Stop);
            };
            let floor = self.hub.floor(&link.project_id);
            // Listen before looking, so an order given meanwhile counts.
            let call = floor.call.notified();
            tokio::pin!(call);
            call.as_mut().enable();
            let now = unix_now()?;
            match floor.wait(&chat_id, &team_id, waiter, now) {
                Turn::Replaced => return Ok(Waited::Stop),
                Turn::Busy => {}
                Turn::Free => {
                    let project_id = link.project_id.clone();
                    let words = self
                        .db
                        .transaction(move |tx| take(tx, &link, &team_id, HANDOUT_MAX, now))
                        .await?;
                    if let Some(words) = words {
                        let busy = Effect::Busy {
                            chat_id,
                            busy: true,
                        };
                        self.hub.apply(&project_id, vec![busy, Effect::News], now);
                        return Ok(Waited::Order(words));
                    }
                }
            }
            tokio::select! {
                called = timeout_at(deadline, call) => {
                    if called.is_err() {
                        return Ok(Waited::Nothing);
                    }
                }
                _ = stopping.wait_for(|stopping| *stopping) => return Ok(Waited::Nothing),
            }
        }
    }
}

/// The chat of this session with the team it leads, unless it ended or leads
/// none.
fn leading_chat(
    connection: &rusqlite::Connection,
    connection_id: &str,
    session_id: &str,
) -> AppResult<Option<(String, String)>> {
    Ok(connection
        .prepare_cached(
            "SELECT id,team_id FROM office_chats
             WHERE connection_id=?1 AND session_id=?2 AND ended_at IS NULL AND team_id IS NOT NULL",
        )?
        .query_row(params![connection_id, session_id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?)
}
