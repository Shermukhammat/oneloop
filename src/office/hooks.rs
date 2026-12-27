//! What Claude Code reports about its chats, and what the office makes of it:
//! characters that act out the work, tasks that move, reports that stay. The
//! reports come through Claude Code's hooks, so they cost no tokens. Only two
//! answers do: a short brief when a chat starts to lead a team, and the task's
//! text for the agent that does it.
use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::{Map, Value, json, value::RawValue};
use uuid::Uuid;

use super::{
    OfficeService, act,
    hub::{Effect, LATE_SECONDS, Moment},
    keys::{Link, SEEN_EVERY},
    model::{Agent, Doing, aloud, clean, clean_line},
    orders::{self, HANDOUT_MAX, MESSAGE_MAX, Said, say},
    runs::{self, Run, Task, Usage, Wanted},
    team,
    tools::{NewStatus, set_status},
};
use crate::{AppResult, auth::token_hash, clock::unix_now, domain::TaskStatus, matching::fold};

/// Claude Code's own small helpers. They act through the agent who asked, not
/// as an agent of the team.
const HELPERS: [&str; 5] = [
    "explore",
    "plan",
    "claude-code-guide",
    "output-style-setup",
    "statusline-setup",
];
/// A leading chat that has said nothing for this long lets another chat show
/// its work through the project manager.
const LEADS_SECONDS: i64 = 30 * 60;
/// Open tasks a new lead reads about. The rest are only counted.
const BRIEF_TASKS: i64 = 15;
/// Tasks that one answer can finish.
const DONE_MAX: usize = 40;

/// One report of Claude Code. Only the parts the office uses are read, and
/// parts that may change their shape stay raw.
#[derive(Debug, Deserialize)]
pub(crate) struct HookEvent {
    session_id: String,
    hook_event_name: String,
    /// The subagent it is about. The chat itself has none.
    #[serde(default)]
    agent_id: Option<String>,
    #[serde(default)]
    agent_type: Option<String>,
    #[serde(default)]
    prompt: Option<String>,
    #[serde(default)]
    tool_name: Option<String>,
    #[serde(default)]
    tool_use_id: Option<String>,
    #[serde(default)]
    tool_input: Option<Box<RawValue>>,
    #[serde(default)]
    tool_response: Option<Box<RawValue>>,
    #[serde(default)]
    last_assistant_message: Option<String>,
    #[serde(default)]
    background_tasks: Option<Box<RawValue>>,
    #[serde(default)]
    error: Option<Box<RawValue>>,
}

impl HookEvent {
    fn tool(&self) -> &str {
        self.tool_name.as_deref().unwrap_or_default()
    }

    fn is_helper(&self) -> bool {
        self.agent_type.as_deref().is_some_and(is_helper)
    }

    /// Whether it only changes what a character does, and nothing that is
    /// saved. Claude Code tells these in the background.
    fn only_shows(&self) -> bool {
        match self.hook_event_name.as_str() {
            "PreToolUse" | "PostToolUseFailure" => !act::starts_agent(self.tool()),
            "PermissionRequest" => true,
            _ => false,
        }
    }
}

fn is_helper(agent_type: &str) -> bool {
    HELPERS
        .iter()
        .any(|name| name.eq_ignore_ascii_case(agent_type))
}

/// A Claude Code chat of a connected folder.
#[derive(Clone, Debug)]
struct Chat {
    id: String,
    team_id: Option<String>,
    last_seen_at: i64,
    ended_at: Option<i64>,
}

impl Chat {
    fn find(connection: &Connection, link_id: &str, session_id: &str) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(
                "SELECT id,team_id,last_seen_at,ended_at FROM office_chats
                 WHERE connection_id=?1 AND session_id=?2",
            )?
            .query_row([link_id, session_id], |row| {
                Ok(Self {
                    id: row.get(0)?,
                    team_id: row.get(1)?,
                    last_seen_at: row.get(2)?,
                    ended_at: row.get(3)?,
                })
            })
            .optional()?)
    }

    /// The chat an event comes from, noted down as here. A chat that ended and
    /// goes on leads its team again, unless another one does now.
    fn here(tx: &Transaction<'_>, link: &Link, session_id: &str, now: i64) -> AppResult<Self> {
        if link
            .last_used_at
            .is_none_or(|last| now - last >= SEEN_EVERY)
        {
            tx.prepare_cached("UPDATE office_connections SET last_used_at=?1 WHERE id=?2")?
                .execute(params![now, link.id])?;
        }
        let Some(mut chat) = Self::find(tx, &link.id, session_id)? else {
            let id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO office_chats (id,connection_id,session_id,started_at,last_seen_at)
                 VALUES (?1,?2,?3,?4,?4)",
                params![id, link.id, session_id, now],
            )?;
            return Ok(Self {
                id,
                team_id: None,
                last_seen_at: now,
                ended_at: None,
            });
        };
        if chat.ended_at.is_some() {
            let led: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM office_chats WHERE team_id=?1 AND ended_at IS NULL)",
                [&chat.team_id],
                |row| row.get(0),
            )?;
            if led {
                chat.team_id = None;
            }
            chat.ended_at = None;
        } else if now - chat.last_seen_at < SEEN_EVERY {
            return Ok(chat);
        }
        tx.prepare_cached(
            "UPDATE office_chats SET last_seen_at=?1,ended_at=NULL,team_id=?2 WHERE id=?3",
        )?
        .execute(params![now, chat.team_id, chat.id])?;
        chat.last_seen_at = now;
        Ok(chat)
    }

    /// Who speaks and acts for the chat itself: its team's lead. A chat
    /// without a team shows through the project manager while no other chat
    /// leads that team.
    fn speaker(&self, connection: &Connection, link: &Link, now: i64) -> AppResult<Option<Agent>> {
        if self.team_id.is_some() {
            return Agent::lead(connection, &link.project_id, self.team_id.as_deref()).map(Some);
        }
        let manager = Agent::lead(connection, &link.project_id, None)?;
        let led: bool = connection
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM office_chats
                 WHERE team_id=?1 AND ended_at IS NULL AND last_seen_at>=?2)",
            )?
            .query_row(params![manager.team_id, now - LEADS_SECONDS], |row| {
                row.get(0)
            })?;
        Ok((!led).then_some(manager))
    }
}

/// The agent who does what an event tells of, and its task.
struct Who {
    agent: Agent,
    task_id: Option<String>,
}

/// What an event came to: the answer for Claude Code, and what the live
/// office shows.
struct Seen {
    project_id: String,
    answer: Option<Value>,
    effects: Vec<Effect>,
}

impl OfficeService {
    /// Takes a report of Claude Code, and returns the answer it gets.
    pub(crate) async fn hook(&self, key: &str, event: HookEvent) -> AppResult<Option<Value>> {
        let key_hash = token_hash(key);
        let event = Arc::new(event);
        let now = unix_now()?;
        let mut seen = None;
        if event.only_shows() {
            let (key_hash, event) = (key_hash.clone(), event.clone());
            seen = self
                .db
                .snapshot(move |connection| show(connection, &key_hash, &event, now))
                .await?;
        }
        let seen = match seen {
            Some(seen) => seen,
            None => {
                self.db
                    .transaction(move |tx| record(tx, &key_hash, &event, now))
                    .await?
            }
        };
        self.hub.apply(&seen.project_id, seen.effects, now);
        Ok(seen.answer)
    }
}

/// An event that changes nothing that is saved. Returns nothing when there is
/// something to save after all, such as a chat the office hasn't met.
fn show(
    connection: &Connection,
    key_hash: &str,
    event: &HookEvent,
    now: i64,
) -> AppResult<Option<Seen>> {
    let link = Link::find(connection, key_hash)?;
    let Some(chat) = Chat::find(connection, &link.id, &event.session_id)? else {
        return Ok(None);
    };
    let run = match event.agent_id.as_deref() {
        Some(worker) => Run::by_worker(connection, &chat.id, worker)?,
        None => None,
    };
    let ended_at = chat
        .ended_at
        .or_else(|| run.as_ref().and_then(|run| run.ended_at));
    if let Some(ended_at) = ended_at {
        // A step that comes in just after the end came before it.
        let late = now - ended_at <= LATE_SECONDS;
        return Ok(late.then(|| Seen {
            project_id: link.project_id,
            answer: None,
            effects: Vec::new(),
        }));
    }
    let is_new_worker = run.is_none() && event.agent_id.is_some() && !event.is_helper();
    if now - chat.last_seen_at >= SEEN_EVERY
        || (is_new_worker && Run::unnamed(connection, &chat.id)?.is_some())
    {
        return Ok(None);
    }
    let who = match run {
        Some(run) => Some(Who {
            agent: Agent::find(connection, &run.agent_id)?,
            task_id: run.task_id,
        }),
        None => chat.speaker(connection, &link, now)?.map(alone),
    };
    let mut effects = vec![leads(&chat)];
    acts(&chat, event, who.as_ref(), &mut effects);
    Ok(Some(Seen {
        project_id: link.project_id,
        answer: None,
        effects,
    }))
}

fn alone(agent: Agent) -> Who {
    Who {
        agent,
        task_id: None,
    }
}

fn leads(chat: &Chat) -> Effect {
    Effect::Leads {
        chat_id: chat.id.clone(),
        team_id: chat.team_id.clone(),
    }
}

/// What a character does for a tool, a failure or a permission.
fn acts(chat: &Chat, event: &HookEvent, who: Option<&Who>, effects: &mut Vec<Effect>) {
    if event.agent_id.is_none() {
        let chat_id = chat.id.clone();
        effects.push(Effect::Step { chat_id });
    }
    let Some(who) = who else { return };
    let tool = event.tool();
    let input = event.tool_input.as_deref();
    let (doing, about) = match event.hook_event_name.as_str() {
        "PermissionRequest" => (Doing::Ask, act::permission(tool, input)),
        "PostToolUseFailure" => match act::act(tool, input, &who.agent.kind) {
            // A check that fails is news. Any other failure is a step.
            (Doing::Test, about) => (Doing::Fail, about),
            _ => (Doing::Think, String::new()),
        },
        _ => {
            if let (true, Some(call_id)) = (tool.starts_with("mcp__office__"), &event.tool_use_id) {
                effects.push(Effect::Called {
                    call_id: call_id.clone(),
                    agent_id: who.agent.id.clone(),
                });
            }
            act::act(tool, input, &who.agent.kind)
        }
    };
    effects.push(acting(chat, who, doing, about));
}

fn acting(chat: &Chat, who: &Who, doing: Doing, about: String) -> Effect {
    Effect::Act {
        chat_id: chat.id.clone(),
        agent_id: who.agent.id.clone(),
        doing,
        about,
        task_id: who.task_id.clone(),
    }
}

/// An event being taken down.
struct Desk<'a> {
    tx: &'a Transaction<'a>,
    link: Link,
    chat: Chat,
    /// The agent who speaks for the chat itself.
    lead: Option<Who>,
    now: i64,
    effects: Vec<Effect>,
}

fn record(tx: &Transaction<'_>, key_hash: &str, event: &HookEvent, now: i64) -> AppResult<Seen> {
    let link = Link::find(tx, key_hash)?;
    let chat = Chat::here(tx, &link, &event.session_id, now)?;
    let lead = chat.speaker(tx, &link, now)?.map(alone);
    let effects = vec![leads(&chat)];
    let mut desk = Desk {
        tx,
        link,
        chat,
        lead,
        now,
        effects,
    };
    let answer = desk.take(event)?;
    Ok(Seen {
        project_id: desk.link.project_id,
        answer,
        effects: desk.effects,
    })
}

impl Desk<'_> {
    fn take(&mut self, event: &HookEvent) -> AppResult<Option<Value>> {
        let starts_agent = act::starts_agent(event.tool());
        match event.hook_event_name.as_str() {
            "UserPromptSubmit" => return self.prompted(event),
            "SessionStart" => return self.starts_over(),
            "PreToolUse" if starts_agent => return self.starts_agent(event),
            "PostToolUse" | "PostToolUseFailure" if starts_agent => self.started_agent(event)?,
            "PreToolUse" | "PostToolUseFailure" | "PermissionRequest" => {
                let who = self.worker(event)?;
                acts(
                    &self.chat,
                    event,
                    who.as_ref().or(self.lead.as_ref()),
                    &mut self.effects,
                );
            }
            "SubagentStop" => self.reported(event)?,
            "Stop" => self.stopped(event)?,
            "Interrupt" => self.turn_ends()?,
            "StopFailure" => self.failed(event)?,
            "SessionEnd" => self.gone()?,
            _ => {}
        }
        Ok(None)
    }

    /// The run of the subagent an event is about. One the office can't place
    /// yet belongs to the run that waits for its subagent, and one that goes
    /// on after its report opens its run again.
    fn run(&self, event: &HookEvent) -> AppResult<Option<Run>> {
        let Some(worker) = event.agent_id.as_deref() else {
            return Ok(None);
        };
        if let Some(run) = Run::by_worker(self.tx, &self.chat.id, worker)? {
            return Ok(Some(run));
        }
        if event.is_helper() {
            return Ok(None);
        }
        let run = Run::unnamed(self.tx, &self.chat.id)?;
        if let Some(run) = &run {
            run.name_worker(self.tx, worker)?;
        }
        Ok(run)
    }

    /// The agent who plays the subagent of an event, at work.
    fn worker(&mut self, event: &HookEvent) -> AppResult<Option<Who>> {
        let Some(run) = self.run(event)? else {
            return Ok(None);
        };
        let agent = Agent::find(self.tx, &run.agent_id)?;
        if run.ended_at.is_some() {
            runs::reopen(self.tx, &run.id)?;
            if let Some(task_id) = &run.task_id {
                self.attempt("move the task back", || {
                    let mut task = Task::find(self.tx, task_id)?;
                    if task.status == TaskStatus::InReview.as_str() {
                        let actor = self.link.actor(&agent);
                        runs::move_to(
                            self.tx,
                            &actor,
                            &mut task,
                            TaskStatus::InProgress,
                            self.now,
                        )?;
                    }
                    Ok(())
                })?;
            }
            self.effects.push(Effect::News);
        }
        Ok(Some(Who {
            agent,
            task_id: run.task_id,
        }))
    }

    /// Does one step, and undoes only that step when it fails. The board has
    /// rules of its own, and none of them may stop the office from following
    /// its agents.
    fn attempt<T>(&self, step: &str, work: impl FnOnce() -> AppResult<T>) -> AppResult<Option<T>> {
        self.tx.execute_batch("SAVEPOINT office_step")?;
        match work() {
            Ok(done) => {
                self.tx.execute_batch("RELEASE office_step")?;
                Ok(Some(done))
            }
            Err(error) => {
                self.tx
                    .execute_batch("ROLLBACK TO office_step; RELEASE office_step")?;
                tracing::warn!(step, code = error.code(), "the office skipped a step");
                Ok(None)
            }
        }
    }

    fn busy(&mut self, busy: bool) {
        self.effects.push(Effect::Busy {
            chat_id: self.chat.id.clone(),
            busy,
        });
    }

    fn lead_acts(&mut self, doing: Doing, about: String) {
        if let Some(lead) = &self.lead {
            self.effects.push(acting(&self.chat, lead, doing, about));
        }
    }

    /// The chat gets something to do: from the person, from its waiter or from
    /// an agent that has finished.
    fn prompted(&mut self, event: &HookEvent) -> AppResult<Option<Value>> {
        let prompt = event.prompt.as_deref().unwrap_or_default().trim();
        self.busy(true);
        if prompt.starts_with("<task-notification>") {
            let reports = self.settle(prompt)?;
            match reports.as_slice() {
                [] => self.lead_acts(Doing::Think, String::new()),
                [name] => self.lead_acts(Doing::Read, format!("{name}’s report")),
                _ => self.lead_acts(Doing::Read, "reports".into()),
            }
            return Ok(None);
        }
        if let Some(words) = office_command(prompt) {
            return self.leads_team(words).map(Some);
        }
        self.lead_acts(Doing::Think, String::new());
        let Some(team_id) = self.chat.team_id.clone() else {
            return Ok(None);
        };
        if !prompt.starts_with(['<', '/']) {
            self.ordered(&team_id, prompt)?;
        }
        let waiting = orders::take(self.tx, &self.link, &team_id, HANDOUT_MAX, self.now)?;
        Ok(waiting.map(|words| {
            self.effects.push(Effect::News);
            context("UserPromptSubmit", words)
        }))
    }

    /// Claude Code has cut the chat's history down, and with it what the chat
    /// knew about its team.
    fn starts_over(&mut self) -> AppResult<Option<Value>> {
        let (Some(_), Some(lead)) = (&self.chat.team_id, &self.lead) else {
            return Ok(None);
        };
        let teams = team::names(self.tx, &self.link.project_id)?;
        let words = brief(self.tx, &self.link, &teams, &lead.agent)?;
        Ok(Some(context("SessionStart", words)))
    }

    /// Shows on the office page what the person asked the team in the chat.
    fn ordered(&mut self, team_id: &str, words: &str) -> AppResult<()> {
        let body = clean(words, MESSAGE_MAX);
        if crate::text::is_blank(&body) {
            return Ok(());
        }
        say(
            self.tx,
            Said {
                project_id: &self.link.project_id,
                kind: "order",
                author_id: &self.link.person_id,
                person_id: &self.link.person_id,
                team_id,
                agent_id: None,
                body: &body,
                taken: true,
            },
            self.now,
        )?;
        self.effects.push(Effect::News);
        Ok(())
    }

    /// The chat starts to lead a team: `/office` and an order, or the name of
    /// a team before it. The chat that led the team goes on as a plain one.
    fn leads_team(&mut self, words: &str) -> AppResult<Value> {
        let teams = team::names(self.tx, &self.link.project_id)?;
        let (team_id, order) = named_team(&teams, words);
        let before: Option<String> = self
            .tx
            .query_row(
                "SELECT id FROM office_chats WHERE team_id=?1 AND ended_at IS NULL AND id<>?2",
                params![team_id, self.chat.id],
                |row| row.get(0),
            )
            .optional()?;
        for (chat_id, team_id) in before
            .into_iter()
            .map(|chat_id| (chat_id, None))
            .chain([(self.chat.id.clone(), Some(team_id.to_owned()))])
        {
            self.tx.execute(
                "UPDATE office_chats SET team_id=?1 WHERE id=?2",
                params![team_id, chat_id],
            )?;
            self.effects.push(Effect::Leads { chat_id, team_id });
        }
        self.chat.team_id = Some(team_id.to_owned());
        let lead = Agent::lead(self.tx, &self.link.project_id, Some(team_id))?;
        let mut words = brief(self.tx, &self.link, &teams, &lead)?;
        self.lead = Some(alone(lead));
        self.lead_acts(Doing::Think, String::new());
        self.ordered(team_id, order)?;
        let room = HANDOUT_MAX.saturating_sub(words.chars().count());
        if let Some(waiting) = orders::take(self.tx, &self.link, team_id, room, self.now)? {
            words.push_str("\n\n");
            words.push_str(&waiting);
        }
        self.effects.push(Effect::News);
        // Its waiter may have to stop, or may start to get orders.
        self.effects.push(Effect::Call);
        Ok(context("UserPromptSubmit", words))
    }

    /// Notes what finished agents used, from the notices Claude Code gives
    /// the chat. Returns their names.
    fn settle(&mut self, prompt: &str) -> AppResult<Vec<String>> {
        let mut names = Vec::new();
        for notice in notices(prompt) {
            let Some(run) = Run::by_call(self.tx, &self.chat.id, notice.call_id)? else {
                continue;
            };
            runs::use_up(self.tx, &run.id, notice.usage)?;
            let outcome = match notice.status {
                "completed" => "done",
                "failed" => "failed",
                _ => "stopped",
            };
            runs::end(self.tx, &run.id, outcome, self.now)?;
            if let Ok(agent) = Agent::find(self.tx, &run.agent_id) {
                names.push(agent.name.clone());
                let who = Who {
                    agent,
                    task_id: None,
                };
                self.effects
                    .push(acting(&self.chat, &who, Doing::Idle, String::new()));
            }
            self.effects.push(Effect::News);
        }
        Ok(names)
    }

    /// Claude Code is about to start a subagent. In a chat that leads a team
    /// it becomes an agent of the office at work on a task, and gets the task's
    /// text instead of the lead's short prompt.
    fn starts_agent(&mut self, event: &HookEvent) -> AppResult<Option<Value>> {
        let input: Map<String, Value> = event
            .tool_input
            .as_deref()
            .and_then(|input| serde_json::from_str(input.get()).ok())
            .unwrap_or_default();
        let part = |name: &str| {
            input
                .get(name)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
        };
        let mut wanted = Wanted {
            subagent_type: part("subagent_type"),
            name: part("name"),
            description: part("description"),
            prompt: part("prompt"),
        };
        let caller = match self.worker(event)? {
            Some(who) => Some(who),
            None => self.lead.as_ref().map(|lead| alone(lead.agent.clone())),
        };
        let Some(caller) = caller else {
            return Ok(None);
        };
        if event.agent_id.is_none() {
            self.busy(true);
        }
        let Some(call_id) = event.tool_use_id.as_deref() else {
            return Ok(None);
        };
        if is_helper(wanted.subagent_type) {
            let who = acting(&self.chat, &caller, Doing::Search, String::new());
            self.effects.push(who);
            return Ok(None);
        }
        let team_id = &caller.agent.team_id;
        let agents = Agent::all(self.tx, &self.link.project_id)?;
        if let Some((agent, work)) = runs::leading_name(&agents, wanted.description) {
            wanted.subagent_type = &agent.handle;
            wanted.description = work;
        }
        // A plain chat leaves the board alone: the agent only shows.
        let planned = match self.chat.team_id {
            Some(_) => self.attempt("give the agent a task", || {
                self.plan_work(&caller.agent, &agents, wanted)
            })?,
            None => None,
        };
        let Some((agent, task, notes)) = planned else {
            let agent = runs::choose(self.tx, &agents, team_id, None, wanted)?;
            self.sets_to_work(call_id, &caller, agent, None)?;
            return Ok(None);
        };
        let project: String = self.tx.query_row(
            "SELECT name FROM projects WHERE id=?1",
            [&self.link.project_id],
            |row| row.get(0),
        )?;
        let prompt = runs::prompt_for(self.tx, &project, &agent, &task, &notes)?;
        let mut input = input.clone();
        input.insert("prompt".into(), prompt.into());
        // The lead reads it again with the report, and so learns the number.
        let label = format!("{}: #{} {}", agent.name, task.number, task.title);
        let label = clean_line(&label, 80);
        input.insert("description".into(), label.into());
        if let Some(model) = &agent.model {
            input.insert("model".into(), model.clone().into());
        }
        self.sets_to_work(call_id, &caller, agent, Some(task.id))?;
        Ok(Some(json!({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            "updatedInput": input,
        }})))
    }

    /// Finds or makes the task that a lead starts an agent for, gives it to
    /// the agent and moves it to In progress. The lead's extra words come
    /// back as notes.
    fn plan_work(
        &self,
        caller: &Agent,
        agents: &[Agent],
        wanted: Wanted<'_>,
    ) -> AppResult<(Agent, Task, String)> {
        let (tx, now, project_id) = (self.tx, self.now, &self.link.project_id);
        let prefix = runs::task_prefix(tx, project_id)?;
        let number = |text| runs::leading_number(text, &prefix);
        let (found, notes) = match (number(wanted.prompt), number(wanted.description)) {
            (Some((number, notes)), _) => (Task::numbered(tx, project_id, number)?, notes),
            (None, Some((number, _))) => (Task::numbered(tx, project_id, number)?, wanted.prompt),
            (None, None) => (
                Task::titled(tx, project_id, wanted.description)?,
                wanted.prompt,
            ),
        };
        let lead = self.link.actor(caller);
        let (mut task, notes) = match found {
            Some(task) => (task, clean(notes, MESSAGE_MAX)),
            None => {
                let title = [wanted.description, wanted.prompt, "Work"]
                    .into_iter()
                    .find(|text| !text.is_empty())
                    .unwrap_or_default();
                let title = title.lines().next().unwrap_or_default();
                let task = runs::new_task(tx, &lead, project_id, title, wanted.prompt, None, now)?;
                (task, String::new())
            }
        };
        let agent = runs::choose(tx, agents, &caller.team_id, Some(&task), wanted)?;
        runs::assign(tx, &lead, &mut task, &agent.id, now)?;
        let actor = self.link.actor(&agent);
        runs::move_to(tx, &actor, &mut task, TaskStatus::InProgress, now)?;
        Ok((agent, task, notes))
    }

    fn sets_to_work(
        &mut self,
        call_id: &str,
        caller: &Who,
        agent: Agent,
        task_id: Option<String>,
    ) -> AppResult<()> {
        runs::start(
            self.tx,
            &self.link.project_id,
            &self.chat.id,
            call_id,
            &agent.id,
            task_id.as_deref(),
            self.now,
        )?;
        if agent.id != caller.agent.id {
            self.effects
                .push(acting(&self.chat, caller, Doing::Talk, agent.name.clone()));
            self.effects.push(Effect::Show(Moment::Hand {
                from: caller.agent.id.clone(),
                to: agent.id.clone(),
                task_id: task_id.clone(),
            }));
        }
        let who = Who { agent, task_id };
        self.effects
            .push(acting(&self.chat, &who, Doing::Think, String::new()));
        self.effects.push(Effect::News);
        Ok(())
    }

    /// Claude Code has started the subagent, or could not. An answer that
    /// already holds the result comes from one that ran to its end.
    fn started_agent(&mut self, event: &HookEvent) -> AppResult<()> {
        #[derive(Default, Deserialize)]
        #[serde(rename_all = "camelCase", default)]
        struct Response {
            agent_id: Option<String>,
            status: Option<String>,
            total_tokens: Option<i64>,
            total_tool_use_count: Option<i64>,
            total_duration_ms: Option<i64>,
        }
        let Some(call_id) = event.tool_use_id.as_deref() else {
            return Ok(());
        };
        let Some(run) = Run::by_call(self.tx, &self.chat.id, call_id)? else {
            return Ok(());
        };
        let response: Response = event
            .tool_response
            .as_deref()
            .and_then(|response| serde_json::from_str(response.get()).ok())
            .unwrap_or_default();
        if let Some(worker) = &response.agent_id {
            run.name_worker(self.tx, worker)?;
        }
        let outcome = if event.hook_event_name == "PostToolUseFailure" {
            "failed"
        } else if response.status.as_deref() == Some("completed") {
            "done"
        } else {
            return Ok(());
        };
        let usage = Usage {
            tokens: response.total_tokens,
            tool_uses: response.total_tool_use_count,
            milliseconds: response.total_duration_ms,
        };
        runs::use_up(self.tx, &run.id, usage)?;
        runs::end(self.tx, &run.id, outcome, self.now)?;
        self.rests(&run)?;
        self.effects.push(Effect::News);
        Ok(())
    }

    fn rests(&mut self, run: &Run) -> AppResult<()> {
        // An agent who left the office has no character to show.
        if let Ok(agent) = Agent::find(self.tx, &run.agent_id) {
            self.effects.push(acting(
                &self.chat,
                &alone(agent),
                Doing::Idle,
                String::new(),
            ));
        }
        Ok(())
    }

    /// An agent has finished: its last words are its report on the task, which
    /// waits in In review for the lead.
    fn reported(&mut self, event: &HookEvent) -> AppResult<()> {
        let Some(run) = self.run(event)? else {
            return Ok(());
        };
        runs::end(self.tx, &run.id, "done", self.now)?;
        self.rests(&run)?;
        self.effects.push(Effect::News);
        let Ok(agent) = Agent::find(self.tx, &run.agent_id) else {
            return Ok(());
        };
        let report = event.last_assistant_message.as_deref().unwrap_or_default();
        if let Some(task_id) = &run.task_id {
            let actor = self.link.actor(&agent);
            self.attempt("keep the report", || {
                runs::comment(self.tx, &actor, task_id, report, self.now)
            })?;
            self.attempt("move the task to review", || {
                let mut task = Task::find(self.tx, task_id)?;
                if task.status == TaskStatus::InProgress.as_str() && !task.blocked {
                    runs::move_to(self.tx, &actor, &mut task, TaskStatus::InReview, self.now)?;
                }
                Ok(())
            })?;
        }
        self.says(&agent.id, report);
        Ok(())
    }

    fn says(&mut self, agent_id: &str, words: &str) {
        let text = aloud(words);
        if !text.is_empty() {
            self.effects.push(Effect::Show(Moment::Say {
                who: agent_id.to_owned(),
                text,
            }));
        }
    }

    /// The chat has answered, for everyone in the office to read. The tasks
    /// that a lead calls done in its answer move there, without another turn.
    fn stopped(&mut self, event: &HookEvent) -> AppResult<()> {
        self.forget_lost(event)?;
        let answer = event.last_assistant_message.as_deref().unwrap_or_default();
        if let (Some(team_id), Some(lead)) = (&self.chat.team_id, &self.lead) {
            let body = clean(answer, MESSAGE_MAX);
            let lead_id = lead.agent.id.clone();
            self.finish_named(&lead.agent, answer)?;
            if !crate::text::is_blank(&body) {
                say(
                    self.tx,
                    Said {
                        project_id: &self.link.project_id,
                        kind: "answer",
                        author_id: &lead_id,
                        person_id: &self.link.person_id,
                        team_id,
                        agent_id: None,
                        body: &body,
                        taken: true,
                    },
                    self.now,
                )?;
                self.effects.push(Effect::News);
                self.says(&lead_id, answer);
            }
        }
        self.turn_ends()
    }

    fn finish_named(&self, lead: &Agent, answer: &str) -> AppResult<()> {
        let (tx, project_id) = (self.tx, &self.link.project_id);
        let actor = self.link.actor(lead);
        let numbers = runs::called_done(answer, &runs::task_prefix(tx, project_id)?);
        for number in numbers.into_iter().take(DONE_MAX) {
            self.attempt("finish a task", || {
                if let Some(mut task) = Task::numbered(tx, project_id, number)? {
                    set_status(tx, &actor, &mut task, NewStatus::Done, "", self.now)?;
                }
                Ok(())
            })?;
        }
        Ok(())
    }

    /// The chat's turn is over, also when the person stopped it: the lead waits
    /// for the agents still at work, or is free.
    fn turn_ends(&mut self) -> AppResult<()> {
        match runs::working(self.tx, &self.chat.id)?.as_slice() {
            [] => self.lead_acts(Doing::Idle, String::new()),
            [name] => self.lead_acts(Doing::Wait, name.clone()),
            [first, second] => self.lead_acts(Doing::Wait, format!("{first} and {second}")),
            names => self.lead_acts(Doing::Wait, format!("{} agents", names.len())),
        }
        self.busy(false);
        Ok(())
    }

    /// Ends the runs whose subagents Claude Code no longer has, such as ones
    /// the person stopped.
    fn forget_lost(&mut self, event: &HookEvent) -> AppResult<()> {
        #[derive(Deserialize)]
        struct Background {
            id: String,
        }
        let Some(tasks) = event.background_tasks.as_deref() else {
            return Ok(());
        };
        let Ok(tasks) = serde_json::from_str::<Vec<Background>>(tasks.get()) else {
            return Ok(());
        };
        let open = self
            .tx
            .prepare_cached(
                "SELECT id,worker_id,agent_id FROM office_runs
                 WHERE chat_id=?1 AND ended_at IS NULL AND worker_id IS NOT NULL",
            )?
            .query_map([&self.chat.id], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    Run {
                        id: row.get(0)?,
                        agent_id: row.get(2)?,
                        task_id: None,
                        ended_at: None,
                    },
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (worker, run) in open {
            if !tasks.iter().any(|task| task.id == worker) {
                runs::end(self.tx, &run.id, "stopped", self.now)?;
                self.rests(&run)?;
                self.effects.push(Effect::News);
            }
        }
        Ok(())
    }

    /// A turn broke off, such as at a usage limit.
    fn failed(&mut self, event: &HookEvent) -> AppResult<()> {
        let reason: String = event
            .error
            .as_deref()
            .and_then(|error| serde_json::from_str::<String>(error.get()).ok())
            .map(|error| clean_line(&error.replace('_', " "), 40))
            .unwrap_or_default();
        if let Some(run) = self.run(event)? {
            runs::end(self.tx, &run.id, "failed", self.now)?;
            if let Ok(agent) = Agent::find(self.tx, &run.agent_id) {
                let who = Who {
                    agent,
                    task_id: run.task_id,
                };
                self.effects
                    .push(acting(&self.chat, &who, Doing::Fail, reason));
            }
            self.effects.push(Effect::News);
        } else if event.agent_id.is_none() {
            self.lead_acts(Doing::Fail, reason);
            self.busy(false);
        }
        Ok(())
    }

    fn gone(&mut self) -> AppResult<()> {
        runs::stop_open(self.tx, &self.chat.id, self.now)?;
        self.tx.execute(
            "UPDATE office_chats SET ended_at=?1,last_seen_at=?1 WHERE id=?2",
            params![self.now, self.chat.id],
        )?;
        self.effects = vec![
            Effect::Gone {
                chat_id: self.chat.id.clone(),
            },
            Effect::News,
        ];
        Ok(())
    }
}

/// The answer to an event that adds words to what the chat reads next.
fn context(event: &str, words: String) -> Value {
    json!({"hookSpecificOutput": {
        "hookEventName": event,
        "additionalContext": words,
    }})
}

/// The words after `/office`, when the prompt is that command.
fn office_command(prompt: &str) -> Option<&str> {
    let words = prompt.strip_prefix("/office")?;
    (words.is_empty() || words.starts_with(char::is_whitespace)).then(|| words.trim())
}

/// The team whose name starts the words, with what follows it, or else the
/// first team with all of them.
fn named_team<'a>(teams: &'a [(String, String)], words: &'a str) -> (&'a str, &'a str) {
    let mut found: Option<(&str, &str)> = None;
    let mut longest = 0;
    for (id, name) in teams {
        // The name as it is written in the prompt: marks and capitals may
        // differ, so it is compared folded, one end at a time.
        let folded = fold(name);
        let end = words
            .char_indices()
            .map(|(start, character)| start + character.len_utf8())
            .take_while(|end| *end <= 4 * NAME_BYTES)
            .filter(|end| fold(&words[..*end]) == folded)
            .last();
        let Some(end) = end else { continue };
        let rest = &words[end..];
        if rest.starts_with(|character: char| character.is_alphanumeric()) {
            continue;
        }
        if folded.len() > longest {
            longest = folded.len();
            found = Some((
                id,
                rest.trim_start_matches([':', ',', '-', '–', '—', '.'])
                    .trim(),
            ));
        }
    }
    found.unwrap_or_else(|| (teams.first().map_or("", |(id, _)| id), words))
}

/// The longest team name in bytes, near enough.
const NAME_BYTES: usize = 60;

/// What a chat needs to know to lead a team, in few words.
fn brief(
    connection: &Connection,
    link: &Link,
    teams: &[(String, String)],
    lead: &Agent,
) -> AppResult<String> {
    let project: String = connection.query_row(
        "SELECT name FROM projects WHERE id=?1",
        [&link.project_id],
        |row| row.get(0),
    )?;
    let agents = Agent::all(connection, &link.project_id)?;
    let team = |id: &str| teams.iter().find(|(team_id, _)| team_id == id);
    let own = team(&lead.team_id).map_or("", |(_, name)| name);
    let mut words = format!(
        "You are {}, {}, lead of team {own} in the \"{project}\" office.",
        lead.name, lead.role
    );
    if !lead.brief.is_empty() {
        words.push(' ');
        words.push_str(&lead.brief);
    }
    words.push_str("\nYour agents:");
    let mut alone = true;
    for agent in &agents {
        if agent.team_id == lead.team_id && !agent.is_lead() {
            words.push_str(&format!("\n- {}, {}", agent.name, agent.role));
            alone = false;
        }
    }
    if alone {
        words.push_str(" none; do the work yourself");
    }
    let others: Vec<String> = agents
        .iter()
        .filter(|agent| agent.is_lead() && agent.id != lead.id)
        .filter_map(|agent| {
            team(&agent.team_id).map(|(_, name)| format!("{name} (lead {})", agent.name))
        })
        .collect();
    if !others.is_empty() {
        words.push_str(&format!(
            "\nOther teams, to talk to with tell: {}",
            others.join(", ")
        ));
    }
    words.push_str(&open_tasks(connection, &link.project_id, BRIEF_TASKS)?);
    Ok(words)
}

/// The unfinished tasks of a project, one line each, what is in work first.
pub(super) fn open_tasks(
    connection: &Connection,
    project_id: &str,
    limit: i64,
) -> AppResult<String> {
    let count: i64 = connection
        .prepare_cached(
            "SELECT COUNT(*) FROM tasks WHERE project_id=?1 AND deleted_at IS NULL
             AND status IN ('planning','in_progress','in_review')",
        )?
        .query_row([project_id], |row| row.get(0))?;
    if count == 0 {
        return Ok("\nNo open tasks.".into());
    }
    let mut words = String::from("\nOpen tasks:");
    let mut listed = 0;
    let mut statement = connection.prepare_cached(
        "SELECT t.task_number,t.title,
            EXISTS(SELECT 1 FROM task_blocks b WHERE b.task_id=t.id AND b.resolved_at IS NULL),
            (SELECT group_concat(u.display_name,', ') FROM task_assignees a
             JOIN users u ON u.id=a.user_id WHERE a.task_id=t.id)
         FROM tasks t WHERE t.project_id=?1 AND t.deleted_at IS NULL AND t.status=?2
         ORDER BY t.position LIMIT ?3",
    )?;
    for (status, name) in [
        ("in_progress", "in progress"),
        ("in_review", "in review"),
        ("planning", "planning"),
    ] {
        let mut rows = statement.query(params![project_id, status, limit - listed])?;
        while let Some(row) = rows.next()? {
            let (number, title, blocked): (i64, String, bool) =
                (row.get(0)?, row.get(1)?, row.get(2)?);
            words.push_str(&format!("\n#{number} {title} ({name}"));
            if blocked {
                words.push_str(", blocked");
            }
            if let Some(people) = row.get::<_, Option<String>>(3)? {
                words.push_str(", ");
                words.push_str(&people);
            }
            words.push(')');
            listed += 1;
        }
    }
    if count > listed {
        words.push_str(&format!("\nand {} more", count - listed));
    }
    Ok(words)
}

/// What Claude Code tells a chat about a subagent that has finished.
#[derive(Debug, PartialEq, Eq)]
struct Notice<'a> {
    call_id: &'a str,
    status: &'a str,
    usage: Usage,
}

fn notices(prompt: &str) -> impl Iterator<Item = Notice<'_>> {
    prompt
        .split("<task-notification>")
        .skip(1)
        .filter_map(|notice| {
            // The agent's own words stand in between, and may hold anything.
            let head = notice.split("<result>").next().unwrap_or_default();
            let tail = notice.rsplit("</result>").next().unwrap_or_default();
            let count = |name: &str| between(tail, name).and_then(|count| count.parse().ok());
            Some(Notice {
                call_id: between(head, "tool-use-id")?,
                status: between(head, "status").unwrap_or("completed"),
                usage: Usage {
                    tokens: count("subagent_tokens").or_else(|| count("total_tokens")),
                    tool_uses: count("tool_uses"),
                    milliseconds: count("duration_ms"),
                },
            })
        })
}

/// The text between a tag's start and its end.
fn between<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let (_, rest) = text.split_once(&format!("<{tag}>"))?;
    let (inside, _) = rest.split_once(&format!("</{tag}>"))?;
    Some(inside.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notice_tells_what_an_agent_used() {
        let prompt = "<task-notification>\n<task-id>a1</task-id>\n\
            <tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n\
            <summary>Agent \"Bek\" finished</summary>\n<result>#3: done. </usage>\
            <subagent_tokens>9</subagent_tokens></result>\n<usage><subagent_tokens>7126\
            </subagent_tokens><tool_uses>4</tool_uses><duration_ms>5400</duration_ms></usage>\n\
            </task-notification>\n<task-notification>\n<tool-use-id>toolu_2</tool-use-id>\n\
            <status>killed</status>\n</task-notification>";
        assert_eq!(
            notices(prompt).collect::<Vec<_>>(),
            [
                Notice {
                    call_id: "toolu_1",
                    status: "completed",
                    usage: Usage {
                        tokens: Some(7126),
                        tool_uses: Some(4),
                        milliseconds: Some(5400),
                    },
                },
                Notice {
                    call_id: "toolu_2",
                    status: "killed",
                    usage: Usage::default(),
                },
            ]
        );
        // The waiter's wake looks alike, but is about no agent.
        let wake = "<task-notification>\n<summary>Stop hook feedback\n</task-notification>";
        assert_eq!(notices(wake).count(), 0);
    }

    #[test]
    fn the_office_command_may_name_a_team() {
        assert_eq!(office_command("/office"), Some(""));
        assert_eq!(office_command("/office  Build it "), Some("Build it"));
        assert_eq!(office_command("/officer hello"), None);
        assert_eq!(office_command("please /office"), None);

        let teams: Vec<(String, String)> = [
            ("a", "Product"),
            ("b", "Market"),
            ("c", "Market team"),
            ("d", "Oʻquv"),
        ]
        .map(|(id, name)| (id.to_owned(), name.to_owned()))
        .into();
        for (words, team, order) in [
            ("Build the page", "a", "Build the page"),
            ("", "a", ""),
            ("market: write a post", "b", "write a post"),
            ("Market team write a post", "c", "write a post"),
            ("Marketing is slow", "a", "Marketing is slow"),
            ("o'quv dars yozing", "d", "dars yozing"),
            ("Product", "a", ""),
        ] {
            assert_eq!(named_team(&teams, words), (team, order), "{words}");
        }
    }
}
