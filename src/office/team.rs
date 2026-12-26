//! The office's commands: opening it, its teams and agents, and the orders and
//! connections that people end in the browser.
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    OfficeService,
    hub::Effect,
    keys,
    model::{Agent, Color, Kind, Look, Model},
    orders, runs, view,
};
use crate::{
    AppError, AppResult,
    access::{Need, require_project},
    auth::{self, Actor},
    clock::unix_now,
    collaboration::{ActivityEvent, ActivityInput, record_activity_tx},
    command::{Command, CommandResult, Mutation, check_revision},
    domain::{NAME_MAX, TaskUpdate, TrackCreate, create_track, update_task},
    input::parse_payload,
    matching::fold,
    text,
};

/// Teams of one office. Each has a room of its own on the floor.
const TEAMS_MAX: usize = 8;
/// Agents of one team, its lead included.
const AGENTS_MAX: usize = 12;
const AGENT_NAME_MAX: usize = 40;
const ROLE_MAX: usize = 60;
const BRIEF_MAX: usize = 1_000;
const HANDLE_MAX: usize = 20;
/// The longest account name, with room for the number that makes one unique.
const USERNAME_MAX: usize = 32;
/// The names of Claude Code's own kinds of agents, which no agent takes.
const RESERVED_HANDLES: [&str; 6] = [
    "claude",
    "explore",
    "general-purpose",
    "office",
    "plan",
    "statusline-setup",
];
/// Where a project's first tasks go when it has no track yet.
const FIRST_TRACK: &str = "Work";
/// The colours of agents who were given none, in turn.
const COLORS: [&str; 8] = [
    "#4f8fe0", "#8f7be0", "#3f9e78", "#e2a33b", "#d8574f", "#c2608f", "#3f8fae", "#7f8b3f",
];
const ACCENT: &str = "#4c8f7a";

crate::command::operations! {
    /// Office commands. Setting up a folder is not one of them, because its
    /// answer is a secret that no retry ledger may keep.
    pub enum OfficeOperation {
        Open = "office.open" => Create,
        Update = "office.update" => Existing,
        Close = "office.close" => Existing,
        AddTeam = "office.team.add" => Create,
        UpdateTeam = "office.team.update" => Existing,
        RemoveTeam = "office.team.remove" => Existing,
        AddAgent = "office.agent.add" => Create,
        UpdateAgent = "office.agent.update" => Existing,
        RemoveAgent = "office.agent.remove" => Existing,
        Order = "office.order" => Create,
        CancelOrder = "office.order.cancel" => None,
        Disconnect = "office.disconnect" => None,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Open {
    project_id: String,
    #[serde(default)]
    accent: Option<Color>,
    teams: Vec<NewTeam>,
}

/// The first agent leads the team.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewTeam {
    name: String,
    agents: Vec<NewAgent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewAgent {
    name: String,
    role: String,
    kind: Kind,
    #[serde(default)]
    brief: String,
    #[serde(default)]
    color: Option<Color>,
    #[serde(default)]
    look: Look,
    #[serde(default)]
    model: Option<Model>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Update {
    project_id: String,
    accent: Color,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectOnly {
    project_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddTeam {
    project_id: String,
    team: NewTeam,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateTeam {
    team_id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TeamOnly {
    team_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddAgent {
    team_id: String,
    agent: NewAgent,
}

/// Replaces what the agent's form holds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateAgent {
    agent_id: String,
    agent: NewAgent,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentOnly {
    agent_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectionOnly {
    connection_id: String,
}

/// What a command did: its answer, and what the live office shows of it.
pub(super) struct Change {
    pub mutation: Mutation,
    pub project_id: String,
    pub effects: Vec<Effect>,
}

impl OfficeService {
    pub async fn execute(
        &self,
        actor: &Actor,
        command: Command<OfficeOperation>,
    ) -> AppResult<CommandResult> {
        actor.require_browser()?;
        let operation = command.operation;
        let envelope = command.envelope()?;
        let actor = actor.clone();
        let (result, applied) = self
            .db
            .transaction(move |tx| {
                let now = unix_now()?;
                let mut applied = None;
                let result = envelope.run(
                    tx,
                    &actor,
                    now,
                    |actor, stored| authorize_replay(tx, actor, stored),
                    |actor| {
                        let change = dispatch(tx, actor, &command, now)?;
                        applied = Some((change.project_id, change.effects, now));
                        Ok(change.mutation)
                    },
                )?;
                Ok((result, applied))
            })
            .await?;
        if let Some((project_id, effects, now)) = applied {
            self.hub.apply(&project_id, effects, now);
            if operation == OfficeOperation::Close {
                self.hub.forget(&project_id);
            }
        }
        Ok(result)
    }
}

fn dispatch(
    tx: &Transaction<'_>,
    actor: &Actor,
    command: &Command<OfficeOperation>,
    now: i64,
) -> AppResult<Change> {
    let payload = &command.payload;
    let expected = command.revision();
    match command.operation {
        OfficeOperation::Open => open(tx, actor, parse_payload(payload)?, now),
        OfficeOperation::Update => update(tx, actor, parse_payload(payload)?, expected, now),
        OfficeOperation::Close => close(tx, actor, parse_payload(payload)?, expected, now),
        OfficeOperation::AddTeam => add_team(tx, actor, parse_payload(payload)?, now),
        OfficeOperation::UpdateTeam => {
            update_team(tx, actor, parse_payload(payload)?, expected, now)
        }
        OfficeOperation::RemoveTeam => {
            remove_team(tx, actor, parse_payload(payload)?, expected, now)
        }
        OfficeOperation::AddAgent => add_agent(tx, actor, parse_payload(payload)?, now),
        OfficeOperation::UpdateAgent => {
            update_agent(tx, actor, parse_payload(payload)?, expected, now)
        }
        OfficeOperation::RemoveAgent => {
            remove_agent(tx, actor, parse_payload(payload)?, expected, now)
        }
        OfficeOperation::Order => orders::order(tx, actor, parse_payload(payload)?, now),
        OfficeOperation::CancelOrder => orders::cancel(tx, actor, parse_payload(payload)?, now),
        OfficeOperation::Disconnect => {
            let input: ConnectionOnly = parse_payload(payload)?;
            keys::disconnect(tx, actor, &input.connection_id, now)
        }
    }
}

/// A retry needs the access of its first run, in the project it changed. A
/// closed office is gone with its rows, so only the project counts.
fn authorize_replay(tx: &Transaction<'_>, actor: &Actor, stored: &CommandResult) -> AppResult<()> {
    let project_id = stored
        .entities
        .iter()
        .find_map(|entity| entity.get("projectId").and_then(Value::as_str))
        .ok_or(AppError::Forbidden)?;
    require_project(tx, actor, project_id, Need::Board, false)
}

/// An office's record in the audit trail, which also tells open pages of the
/// project to read it again.
pub(super) fn office_activity(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    event_type: &str,
    now: i64,
) -> AppResult<ActivityEvent> {
    record_activity_tx(
        tx,
        actor,
        ActivityInput {
            project_id: Some(project_id),
            entity_type: "office",
            entity_id: project_id,
            task_id: None,
            event_type,
            field_key: None,
            before: None,
            after: None,
            metadata: json!({}),
            entity_revision: None,
        },
        now,
    )
}

/// The change of one of the office's records, which `id` names. The page reads
/// the office again after each, so the answer only names it.
fn change(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    (entity_type, id): (&'static str, &str),
    event_type: &str,
    now: i64,
) -> AppResult<Change> {
    let entity = json!({"entityType": entity_type, "id": id, "projectId": project_id});
    let event = office_activity(tx, actor, project_id, event_type, now)?;
    Ok(Change {
        mutation: Mutation::one(entity, event, entity_type, id),
        project_id: project_id.to_owned(),
        effects: vec![Effect::News],
    })
}

fn open(tx: &Transaction<'_>, actor: &Actor, input: Open, now: i64) -> AppResult<Change> {
    let project_id = &input.project_id;
    require_project(tx, actor, project_id, Need::Board, false)?;
    if view::office_revision(tx, project_id)?.is_some() {
        return Err(AppError::Conflict(
            "the project already has an office".into(),
        ));
    }
    if !(1..=TEAMS_MAX).contains(&input.teams.len()) {
        return Err(AppError::validation(
            "teams",
            format!("must be 1 to {TEAMS_MAX} teams"),
        ));
    }
    if first_track(tx, project_id)?.is_none() {
        let track = TrackCreate {
            project_id: project_id.clone(),
            name: FIRST_TRACK.into(),
        };
        create_track(tx, actor, track, now)?;
    }
    let accent = input.accent.as_ref().map_or(ACCENT, Color::as_str);
    tx.execute(
        "INSERT INTO offices (project_id,accent,created_by,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?4)",
        params![project_id, accent, actor.user_id, now],
    )?;
    for (position, team) in input.teams.into_iter().enumerate() {
        insert_team(tx, actor, project_id, position as i64, team, now)?;
    }
    change(
        tx,
        actor,
        project_id,
        ("office", project_id),
        "office.opened",
        now,
    )
}

/// The track of tasks that the office makes: the first of the roadmap.
pub(super) fn first_track(connection: &Connection, project_id: &str) -> AppResult<Option<String>> {
    Ok(connection
        .prepare_cached(
            "SELECT id FROM tracks WHERE project_id=?1 AND deleted_at IS NULL
             ORDER BY position LIMIT 1",
        )?
        .query_row([project_id], |row| row.get(0))
        .optional()?)
}

fn update(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: Update,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let project_id = &input.project_id;
    require_revision(tx, actor, project_id, expected)?;
    tx.execute(
        "UPDATE offices SET accent=?1,updated_at=?2,revision=revision+1 WHERE project_id=?3",
        params![input.accent.as_str(), now, project_id],
    )?;
    change(
        tx,
        actor,
        project_id,
        ("office", project_id),
        "office.updated",
        now,
    )
}

fn require_revision(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    expected: i64,
) -> AppResult<()> {
    require_project(tx, actor, project_id, Need::Board, false)?;
    let revision =
        view::office_revision(tx, project_id)?.ok_or(AppError::NotFound { resource: "office" })?;
    check_revision(expected, revision)
}

/// Closes the office for good. Its agents leave, their unfinished tasks stay on
/// the board without them, and what they did and wrote stays too.
fn close(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: ProjectOnly,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let project_id = &input.project_id;
    require_revision(tx, actor, project_id, expected)?;
    for agent in Agent::all(tx, project_id)? {
        remove(tx, actor, &agent, None, now)?;
    }
    tx.execute("DELETE FROM offices WHERE project_id=?1", [project_id])?;
    change(
        tx,
        actor,
        project_id,
        ("office", project_id),
        "office.closed",
        now,
    )
}

fn add_team(tx: &Transaction<'_>, actor: &Actor, input: AddTeam, now: i64) -> AppResult<Change> {
    let project_id = &input.project_id;
    require_project(tx, actor, project_id, Need::Board, false)?;
    view::require_office(tx, project_id)?;
    let (count, position): (i64, i64) = tx.query_row(
        "SELECT COUNT(*),COALESCE(MAX(position),-1)+1 FROM office_teams WHERE project_id=?1",
        [project_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if count >= TEAMS_MAX as i64 {
        return Err(AppError::PreconditionFailed(format!(
            "an office has room for {TEAMS_MAX} teams"
        )));
    }
    let id = insert_team(tx, actor, project_id, position, input.team, now)?;
    change(
        tx,
        actor,
        project_id,
        ("officeTeam", &id),
        "office.team_added",
        now,
    )
}

fn insert_team(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    position: i64,
    team: NewTeam,
    now: i64,
) -> AppResult<String> {
    let name = text::single_line(&team.name, "name", NAME_MAX)?;
    if !(1..=AGENTS_MAX).contains(&team.agents.len()) {
        return Err(AppError::validation(
            "agents",
            format!("must be 1 to {AGENTS_MAX} agents, the lead first"),
        ));
    }
    let id = Uuid::now_v7().to_string();
    tx.execute(
        "INSERT INTO office_teams (id,project_id,name,position,created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?5)",
        params![id, project_id, name, position, now],
    )?;
    for (seat, agent) in team.agents.into_iter().enumerate() {
        insert_agent(tx, actor, (project_id, &id, seat as i64), agent, now)?;
    }
    Ok(id)
}

/// The teams of an office in their order, by ID and name.
pub(super) fn names(connection: &Connection, project_id: &str) -> AppResult<Vec<(String, String)>> {
    Ok(connection
        .prepare_cached("SELECT id,name FROM office_teams WHERE project_id=?1 ORDER BY position")?
        .query_map([project_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?)
}

struct TeamRow {
    project_id: String,
    revision: i64,
    /// Whether it is the first team, whose lead is the project manager.
    is_first: bool,
}

fn team_row(tx: &Transaction<'_>, actor: &Actor, team_id: &str) -> AppResult<TeamRow> {
    let team = tx
        .query_row(
            "SELECT project_id,revision,NOT EXISTS(SELECT 1 FROM office_teams o
                WHERE o.project_id=t.project_id AND o.position<t.position)
             FROM office_teams t WHERE id=?1",
            [team_id],
            |row| {
                Ok(TeamRow {
                    project_id: row.get(0)?,
                    revision: row.get(1)?,
                    is_first: row.get(2)?,
                })
            },
        )
        .optional()?
        .ok_or(AppError::NotFound { resource: "team" })?;
    require_project(tx, actor, &team.project_id, Need::Board, false)?;
    Ok(team)
}

fn update_team(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: UpdateTeam,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let team = team_row(tx, actor, &input.team_id)?;
    check_revision(expected, team.revision)?;
    let name = text::single_line(&input.name, "name", NAME_MAX)?;
    tx.execute(
        "UPDATE office_teams SET name=?1,updated_at=?2,revision=revision+1 WHERE id=?3",
        params![name, now, input.team_id],
    )?;
    change(
        tx,
        actor,
        &team.project_id,
        ("officeTeam", &input.team_id),
        "office.team_updated",
        now,
    )
}

/// Removes a team with its agents. The project manager gets their unfinished
/// tasks.
fn remove_team(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: TeamOnly,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let team = team_row(tx, actor, &input.team_id)?;
    check_revision(expected, team.revision)?;
    if team.is_first {
        return Err(AppError::PreconditionFailed(
            "the project manager's team stays as long as the office".into(),
        ));
    }
    let manager = Agent::lead(tx, &team.project_id, None)?;
    for agent in Agent::all(tx, &team.project_id)? {
        if agent.team_id == input.team_id {
            remove(tx, actor, &agent, Some(&manager), now)?;
        }
    }
    // Its chat goes on as a plain one.
    let chat: Option<String> = tx
        .query_row(
            "SELECT id FROM office_chats WHERE team_id=?1 AND ended_at IS NULL",
            [&input.team_id],
            |row| row.get(0),
        )
        .optional()?;
    tx.execute("DELETE FROM office_teams WHERE id=?1", [&input.team_id])?;
    let mut done = change(
        tx,
        actor,
        &team.project_id,
        ("officeTeam", &input.team_id),
        "office.team_removed",
        now,
    )?;
    done.effects.extend(chat.map(|chat_id| Effect::Leads {
        chat_id,
        team_id: None,
    }));
    done.effects.push(Effect::Call);
    Ok(done)
}

fn add_agent(tx: &Transaction<'_>, actor: &Actor, input: AddAgent, now: i64) -> AppResult<Change> {
    let team = team_row(tx, actor, &input.team_id)?;
    let (count, seat): (i64, i64) = tx.query_row(
        "SELECT COUNT(*),COALESCE(MAX(seat),-1)+1 FROM office_agents WHERE team_id=?1",
        [&input.team_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if count >= AGENTS_MAX as i64 {
        return Err(AppError::PreconditionFailed(format!(
            "a team's room has {AGENTS_MAX} desks"
        )));
    }
    let place = (team.project_id.as_str(), input.team_id.as_str(), seat);
    let id = insert_agent(tx, actor, place, input.agent, now)?;
    change(
        tx,
        actor,
        &team.project_id,
        ("officeAgent", &id),
        "office.agent_added",
        now,
    )
}

/// An agent's form, checked.
struct Checked {
    name: String,
    role: String,
    brief: String,
    look: String,
}

fn check_agent(input: &NewAgent) -> AppResult<Checked> {
    Ok(Checked {
        name: text::single_line(&input.name, "name", AGENT_NAME_MAX)?,
        role: text::single_line(&input.role, "role", ROLE_MAX)?,
        brief: text::optional(&input.brief, "brief", BRIEF_MAX)?,
        look: serde_json::to_string(&input.look)
            .map_err(|error| AppError::internal(format!("serialize look: {error}")))?,
    })
}

/// Makes an agent: the account that tasks and comments name, its membership,
/// which lets it work on the board, and its desk.
fn insert_agent(
    tx: &Transaction<'_>,
    actor: &Actor,
    (project_id, team_id, seat): (&str, &str, i64),
    input: NewAgent,
    now: i64,
) -> AppResult<String> {
    let checked = check_agent(&input)?;
    let handle = free_handle(tx, project_id, &checked.name, None)?;
    let username = free_username(tx, project_id, &handle)?;
    let id = auth::insert_agent(tx, &username, &checked.name, now, &actor.user_id)?;
    tx.execute(
        "INSERT INTO project_memberships
         (project_id,user_id,manage_roadmap,manage_board,created_at,updated_at)
         VALUES (?1,?2,0,1,?3,?3)",
        params![project_id, id, now],
    )?;
    let agents: i64 = tx.query_row(
        "SELECT COUNT(*) FROM office_agents WHERE project_id=?1",
        [project_id],
        |row| row.get(0),
    )?;
    let color = input
        .color
        .as_ref()
        .map_or(COLORS[agents as usize % COLORS.len()], Color::as_str);
    tx.execute(
        "INSERT INTO office_agents
         (user_id,project_id,team_id,seat,handle,role,kind,brief,color,look_json,model,
          created_at,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12)",
        params![
            id,
            project_id,
            team_id,
            seat,
            handle,
            checked.role,
            input.kind.as_str(),
            checked.brief,
            color,
            checked.look,
            input.model.map(Model::as_str),
            now
        ],
    )?;
    Ok(id)
}

/// A short name in plain letters, such as `mina`, that no agent of the office
/// has but `own`, who gets a new one. Claude Code starts the agent by it.
fn free_handle(
    tx: &Transaction<'_>,
    project_id: &str,
    name: &str,
    own: Option<&str>,
) -> AppResult<String> {
    let mut base = String::new();
    for character in fold(name).chars() {
        if character.is_ascii_alphanumeric() {
            base.push(character);
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    base.truncate(HANDLE_MAX);
    let base = match base.trim_end_matches('-') {
        "" => "agent",
        base => base,
    };
    let mut taken = tx.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM office_agents
         WHERE project_id=?1 AND handle=?2 AND user_id IS NOT ?3)",
    )?;
    first_free(base, |handle| {
        Ok(RESERVED_HANDLES.contains(&handle)
            || taken.query_row(params![project_id, handle, own], |row| row.get(0))?)
    })
}

/// The agent's account name: its handle and the project's task prefix, such as
/// `mina.web`.
fn free_username(tx: &Transaction<'_>, project_id: &str, handle: &str) -> AppResult<String> {
    let prefix: String = tx.query_row(
        "SELECT lower(task_prefix) FROM projects WHERE id=?1",
        [project_id],
        |row| row.get(0),
    )?;
    let mut taken = tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM users WHERE username=?1)")?;
    let mut base = format!("{handle}.{prefix}");
    base.truncate(USERNAME_MAX - 3);
    first_free(&base, |username| {
        Ok(taken.query_row([username], |row| row.get(0))?)
    })
}

fn first_free(base: &str, mut is_taken: impl FnMut(&str) -> AppResult<bool>) -> AppResult<String> {
    if !is_taken(base)? {
        return Ok(base.to_owned());
    }
    for number in 2..10_000 {
        let name = format!("{base}-{number}");
        if !is_taken(&name)? {
            return Ok(name);
        }
    }
    Err(AppError::Conflict("too many agents have this name".into()))
}

fn agent_row(tx: &Transaction<'_>, actor: &Actor, agent_id: &str) -> AppResult<(Agent, i64)> {
    let agent = Agent::find(tx, agent_id)?;
    require_project(tx, actor, &agent.project_id, Need::Board, false)?;
    let revision = tx.query_row(
        "SELECT revision FROM office_agents WHERE user_id=?1",
        [agent_id],
        |row| row.get(0),
    )?;
    Ok((agent, revision))
}

fn update_agent(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: UpdateAgent,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let (agent, revision) = agent_row(tx, actor, &input.agent_id)?;
    check_revision(expected, revision)?;
    let checked = check_agent(&input.agent)?;
    if checked.name != agent.name {
        tx.execute(
            "UPDATE users SET display_name=?1,updated_at=?2,revision=revision+1 WHERE id=?3",
            params![checked.name, now, agent.id],
        )?;
        let handle = free_handle(tx, &agent.project_id, &checked.name, Some(&agent.id))?;
        tx.execute(
            "UPDATE office_agents SET handle=?1 WHERE user_id=?2",
            params![handle, agent.id],
        )?;
    }
    tx.execute(
        "UPDATE office_agents SET role=?1,kind=?2,brief=?3,color=COALESCE(?4,color),look_json=?5,
         model=?6,updated_at=?7,revision=revision+1 WHERE user_id=?8",
        params![
            checked.role,
            input.agent.kind.as_str(),
            checked.brief,
            input.agent.color.as_ref().map(Color::as_str),
            checked.look,
            input.agent.model.map(Model::as_str),
            now,
            agent.id
        ],
    )?;
    change(
        tx,
        actor,
        &agent.project_id,
        ("officeAgent", &agent.id),
        "office.agent_updated",
        now,
    )
}

fn remove_agent(
    tx: &Transaction<'_>,
    actor: &Actor,
    input: AgentOnly,
    expected: i64,
    now: i64,
) -> AppResult<Change> {
    let (agent, revision) = agent_row(tx, actor, &input.agent_id)?;
    check_revision(expected, revision)?;
    if agent.is_lead() {
        return Err(AppError::PreconditionFailed(
            "a team keeps its lead; change the lead, or remove the team".into(),
        ));
    }
    let lead = Agent::lead(tx, &agent.project_id, Some(&agent.team_id))?;
    remove(tx, actor, &agent, Some(&lead), now)?;
    change(
        tx,
        actor,
        &agent.project_id,
        ("officeAgent", &agent.id),
        "office.agent_removed",
        now,
    )
}

/// Takes an agent out of the office. `heir` gets its unfinished tasks. The
/// account stays, inactive, for what the agent did and wrote.
fn remove(
    tx: &Transaction<'_>,
    actor: &Actor,
    agent: &Agent,
    heir: Option<&Agent>,
    now: i64,
) -> AppResult<()> {
    let tasks = tx
        .prepare_cached(
            "SELECT t.id,t.revision FROM task_assignees a JOIN tasks t ON t.id=a.task_id
             WHERE a.user_id=?1 AND t.deleted_at IS NULL AND t.status<>'done'",
        )?
        .query_map([&agent.id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (task_id, revision) in tasks {
        let mut assignees = runs::assignees(tx, &task_id)?;
        assignees.retain(|id| *id != agent.id);
        if let Some(heir) = heir
            && !assignees.contains(&heir.id)
        {
            assignees.push(heir.id.clone());
        }
        let update = TaskUpdate {
            assignee_ids: Some(assignees),
            ..runs::no_change(&task_id)
        };
        update_task(tx, actor, update, revision, now)?;
    }
    tx.execute(
        "UPDATE office_runs SET ended_at=?1,outcome='stopped' WHERE agent_id=?2 AND ended_at IS NULL",
        params![now, agent.id],
    )?;
    tx.execute(
        "DELETE FROM project_memberships WHERE project_id=?1 AND user_id=?2",
        params![agent.project_id, agent.id],
    )?;
    tx.execute("DELETE FROM office_agents WHERE user_id=?1", [&agent.id])?;
    retire(tx, &agent.id, now)
}

fn retire(tx: &Transaction<'_>, agent_id: &str, now: i64) -> AppResult<()> {
    tx.execute(
        "UPDATE users SET is_active=0,updated_at=?1,revision=revision+1 WHERE id=?2 AND is_agent=1",
        params![now, agent_id],
    )?;
    Ok(())
}

/// Retires the agents of a project that is about to be deleted with its office.
pub(crate) fn retire_agents(tx: &Transaction<'_>, project_id: &str, now: i64) -> AppResult<()> {
    for agent in Agent::all(tx, project_id)? {
        retire(tx, &agent.id, now)?;
    }
    Ok(())
}
