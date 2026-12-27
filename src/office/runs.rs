//! Pieces of work: which agent plays a subagent of Claude Code, the task it
//! works on, and what becomes of both when it reports.
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use uuid::Uuid;

use super::model::{Agent, Kind, clean, clean_line};
use crate::{
    AppError, AppResult,
    auth::Actor,
    collaboration::{COMMENT_MAX, CommentCreate, create_comment},
    domain::{
        TASK_DESCRIPTION_MAX, TASK_TITLE_MAX, TaskCreate, TaskMove, TaskStatus, TaskUpdate,
        create_task, move_task, update_task,
    },
    matching::{fold, words_in},
};

/// How much of a task's text is searched for words about the kind of work.
const SEARCHED_CHARS: usize = 1_000;
/// Words of roles that say nothing about the work.
const COMMON_IN_ROLES: [&str; 6] = ["and", "for", "the", "general", "developer", "engineer"];

/// One piece of work of one agent.
#[derive(Debug)]
pub(super) struct Run {
    pub id: String,
    pub agent_id: String,
    pub task_id: Option<String>,
    pub ended_at: Option<i64>,
}

impl Run {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            agent_id: row.get(1)?,
            task_id: row.get(2)?,
            ended_at: row.get(3)?,
        })
    }

    pub(super) fn by_call(
        connection: &Connection,
        chat_id: &str,
        call_id: &str,
    ) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(
                "SELECT id,agent_id,task_id,ended_at FROM office_runs
                 WHERE chat_id=?1 AND call_id=?2",
            )?
            .query_row([chat_id, call_id], Self::from_row)
            .optional()?)
    }

    /// The run of a subagent. One that Claude Code started again keeps its
    /// first run.
    pub(super) fn by_worker(
        connection: &Connection,
        chat_id: &str,
        worker_id: &str,
    ) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(
                "SELECT id,agent_id,task_id,ended_at FROM office_runs
                 WHERE chat_id=?1 AND worker_id=?2 ORDER BY started_at DESC LIMIT 1",
            )?
            .query_row([chat_id, worker_id], Self::from_row)
            .optional()?)
    }

    /// The oldest run whose subagent hasn't said who it is yet.
    pub(super) fn unnamed(connection: &Connection, chat_id: &str) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(
                "SELECT id,agent_id,task_id,ended_at FROM office_runs
                 WHERE chat_id=?1 AND worker_id IS NULL AND ended_at IS NULL
                 ORDER BY started_at,id LIMIT 1",
            )?
            .query_row([chat_id], Self::from_row)
            .optional()?)
    }

    pub(super) fn name_worker(&self, tx: &Transaction<'_>, worker_id: &str) -> AppResult<()> {
        tx.prepare_cached("UPDATE office_runs SET worker_id=?1 WHERE id=?2 AND worker_id IS NULL")?
            .execute([worker_id, &self.id])?;
        Ok(())
    }
}

/// Records that an agent starts to work.
pub(super) fn start(
    tx: &Transaction<'_>,
    project_id: &str,
    chat_id: &str,
    call_id: &str,
    agent_id: &str,
    task_id: Option<&str>,
    now: i64,
) -> AppResult<()> {
    tx.prepare_cached(
        "INSERT INTO office_runs (id,project_id,chat_id,call_id,agent_id,task_id,started_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(chat_id,call_id) DO NOTHING",
    )?
    .execute(params![
        Uuid::now_v7().to_string(),
        project_id,
        chat_id,
        call_id,
        agent_id,
        task_id,
        now
    ])?;
    Ok(())
}

/// Ends a run, unless it has ended.
pub(super) fn end(tx: &Transaction<'_>, run_id: &str, outcome: &str, now: i64) -> AppResult<()> {
    tx.prepare_cached(
        "UPDATE office_runs SET ended_at=?1,outcome=?2 WHERE id=?3 AND ended_at IS NULL",
    )?
    .execute(params![now, outcome, run_id])?;
    Ok(())
}

/// Opens a run again whose subagent goes on.
pub(super) fn reopen(tx: &Transaction<'_>, run_id: &str) -> AppResult<()> {
    tx.prepare_cached("UPDATE office_runs SET ended_at=NULL,outcome=NULL WHERE id=?1")?
        .execute([run_id])?;
    Ok(())
}

/// What a run used, as Claude Code counts it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Usage {
    pub tokens: Option<i64>,
    pub tool_uses: Option<i64>,
    pub milliseconds: Option<i64>,
}

pub(super) fn use_up(tx: &Transaction<'_>, run_id: &str, usage: Usage) -> AppResult<()> {
    let positive = |count: Option<i64>| count.filter(|count| *count >= 0);
    tx.prepare_cached(
        "UPDATE office_runs SET tokens=COALESCE(?1,tokens),tool_uses=COALESCE(?2,tool_uses),
         seconds=COALESCE(?3,seconds) WHERE id=?4",
    )?
    .execute(params![
        positive(usage.tokens),
        positive(usage.tool_uses),
        positive(usage.milliseconds).map(|time| time / 1_000),
        run_id
    ])?;
    Ok(())
}

/// Ends every open run of a chat that is over.
pub(super) fn stop_open(tx: &Transaction<'_>, chat_id: &str, now: i64) -> AppResult<()> {
    tx.execute(
        "UPDATE office_runs SET ended_at=?1,outcome='stopped' WHERE chat_id=?2 AND ended_at IS NULL",
        params![now, chat_id],
    )?;
    Ok(())
}

/// The agents still at work for a chat, by name.
pub(super) fn working(connection: &Connection, chat_id: &str) -> AppResult<Vec<String>> {
    Ok(connection
        .prepare_cached(
            "SELECT DISTINCT u.display_name FROM office_runs r JOIN users u ON u.id=r.agent_id
             WHERE r.chat_id=?1 AND r.ended_at IS NULL ORDER BY r.started_at",
        )?
        .query_map([chat_id], |row| row.get(0))?
        .collect::<Result<_, _>>()?)
}

/// A task, as the office reads it.
#[derive(Clone, Debug)]
pub(super) struct Task {
    pub id: String,
    pub number: i64,
    pub title: String,
    pub description: String,
    pub status: String,
    pub blocked: bool,
    pub revision: i64,
}

impl Task {
    const COLUMNS: &str = "t.id,t.task_number,t.title,t.description,t.status,
        EXISTS(SELECT 1 FROM task_blocks b WHERE b.task_id=t.id AND b.resolved_at IS NULL),
        t.revision";

    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            number: row.get(1)?,
            title: row.get(2)?,
            description: row.get(3)?,
            status: row.get(4)?,
            blocked: row.get(5)?,
            revision: row.get(6)?,
        })
    }

    pub(super) fn find(connection: &Connection, id: &str) -> AppResult<Self> {
        connection
            .prepare_cached(&format!(
                "SELECT {} FROM tasks t WHERE t.id=?1 AND t.deleted_at IS NULL",
                Self::COLUMNS
            ))?
            .query_row([id], Self::from_row)
            .optional()?
            .ok_or(AppError::NotFound { resource: "task" })
    }

    /// Task `#12` of a project.
    pub(super) fn numbered(
        connection: &Connection,
        project_id: &str,
        number: i64,
    ) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(&format!(
                "SELECT {} FROM tasks t
                 WHERE t.project_id=?1 AND t.task_number=?2 AND t.deleted_at IS NULL",
                Self::COLUMNS
            ))?
            .query_row(params![project_id, number], Self::from_row)
            .optional()?)
    }

    /// An unfinished task with this title that no agent is at work on.
    pub(super) fn titled(
        connection: &Connection,
        project_id: &str,
        title: &str,
    ) -> AppResult<Option<Self>> {
        Ok(connection
            .prepare_cached(&format!(
                "SELECT {} FROM tasks t INDEXED BY tasks_project_status_idx
                 WHERE t.project_id=?1 AND t.deleted_at IS NULL
                 AND t.status IN ('planning','in_progress','in_review') AND t.search_title=?2
                 AND NOT EXISTS(SELECT 1 FROM office_runs r
                    WHERE r.task_id=t.id AND r.ended_at IS NULL)
                 ORDER BY t.task_number DESC LIMIT 1",
                Self::COLUMNS
            ))?
            .query_row(params![project_id, fold(title)], Self::from_row)
            .optional()?)
    }
}

/// The task number at the start of a text, such as `#12` or `WEB-012`, and
/// what follows it.
pub(super) fn leading_number<'a>(text: &'a str, prefix: &str) -> Option<(i64, &'a str)> {
    let text = text.trim_start();
    let text = ["task ", "Task "]
        .iter()
        .find_map(|word| text.strip_prefix(word))
        .unwrap_or(text);
    let digits = match text.strip_prefix('#') {
        Some(digits) => digits,
        None => {
            let (start, digits) = text.split_at_checked(prefix.len())?;
            start
                .eq_ignore_ascii_case(prefix)
                .then(|| digits.strip_prefix('-'))??
        }
    };
    let end = digits
        .find(|character: char| !character.is_ascii_digit())
        .unwrap_or(digits.len());
    let number = digits[..end].parse().ok().filter(|number| *number > 0)?;
    let rest = &digits[end..];
    // `#12ab` is no task number, such as a color.
    if rest.starts_with(|character: char| character.is_alphanumeric()) {
        return None;
    }
    Some((
        number,
        rest.trim_start()
            .trim_start_matches([':', '.', ',', '-', '–', '—', ')'])
            .trim(),
    ))
}

/// The tasks that an answer calls done in words of their own, such as
/// `#12 done` or `#12, #13 done`.
pub(super) fn called_done(answer: &str, prefix: &str) -> Vec<i64> {
    let whole = |word| match leading_number(word, prefix) {
        Some((number, "")) => Some(number),
        _ => None,
    };
    answer
        .to_lowercase()
        .split(['\n', '.', '!', ';'])
        .filter_map(|words| {
            words
                .trim_matches(|character: char| {
                    !character.is_alphanumeric() && !matches!(character, '#' | '?')
                })
                .strip_suffix("done")?
                .split([' ', ',', ':', '&'])
                .filter(|word| {
                    !matches!(*word, "" | "task" | "tasks" | "and" | "is" | "are" | "done")
                })
                .map(whole)
                .collect::<Option<Vec<_>>>()
        })
        .flatten()
        .collect()
}

/// The agent whose name stands before the work, as in `Mina: Pricing page`,
/// and the work.
pub(super) fn leading_name<'a, 'b>(
    agents: &'a [Agent],
    text: &'b str,
) -> Option<(&'a Agent, &'b str)> {
    let (name, work) = text.split_once(':')?;
    let agent = agents.iter().find(|agent| agent.is_called(name))?;
    Some((agent, work.trim_start()))
}

pub(super) fn task_prefix(connection: &Connection, project_id: &str) -> AppResult<String> {
    Ok(connection
        .prepare_cached("SELECT task_prefix FROM projects WHERE id=?1")?
        .query_row([project_id], |row| row.get(0))?)
}

pub(super) fn assignees(connection: &Connection, task_id: &str) -> AppResult<Vec<String>> {
    Ok(connection
        .prepare_cached("SELECT user_id FROM task_assignees WHERE task_id=?1 ORDER BY user_id")?
        .query_map([task_id], |row| row.get(0))?
        .collect::<Result<_, _>>()?)
}

/// An update that changes nothing yet.
pub(super) fn no_change(task_id: &str) -> TaskUpdate {
    TaskUpdate {
        task_id: task_id.to_owned(),
        track_id: None,
        epic_id: None,
        title: None,
        description: None,
        deadline: None,
        assignee_ids: None,
    }
}

/// Makes a task for work that came without one. The actor is the agent who
/// asked for it.
pub(super) fn new_task(
    tx: &Transaction<'_>,
    actor: &Actor,
    project_id: &str,
    title: &str,
    details: &str,
    agent: Option<&Agent>,
    now: i64,
) -> AppResult<Task> {
    let track_id = super::team::first_track(tx, project_id)?.ok_or_else(|| {
        AppError::PreconditionFailed("the project has no track for new tasks".into())
    })?;
    let input = TaskCreate {
        project_id: project_id.to_owned(),
        track_id: Some(track_id),
        epic_id: None,
        title: clean_line(title, TASK_TITLE_MAX),
        description: clean(details, TASK_DESCRIPTION_MAX),
        deadline: None,
        assignee_ids: agent.iter().map(|agent| agent.id.clone()).collect(),
        checklist: Vec::new(),
    };
    let made = create_task(tx, actor, input, now, None)?;
    let id = made
        .resource_id
        .ok_or_else(|| AppError::internal("a new task has no ID"))?;
    Task::find(tx, &id)
}

/// Assigns the task to an agent, beside the people on it and the agents that
/// work on it now. The other agents leave it.
pub(super) fn assign(
    tx: &Transaction<'_>,
    actor: &Actor,
    task: &mut Task,
    agent_id: &str,
    now: i64,
) -> AppResult<()> {
    let before = assignees(tx, &task.id)?;
    let mut stays = tx.prepare_cached(
        "SELECT u.is_agent=0 OR EXISTS(SELECT 1 FROM office_runs r
            WHERE r.agent_id=u.id AND r.task_id=?2 AND r.ended_at IS NULL)
         FROM users u WHERE u.id=?1",
    )?;
    let mut after = Vec::new();
    for user_id in &before {
        if user_id == agent_id || stays.query_row([user_id, &task.id], |row| row.get(0))? {
            after.push(user_id.clone());
        }
    }
    if !after.iter().any(|user_id| user_id == agent_id) {
        after.push(agent_id.to_owned());
    }
    if after.len() == before.len() && before.iter().any(|user_id| user_id == agent_id) {
        return Ok(());
    }
    let update = TaskUpdate {
        assignee_ids: Some(after),
        ..no_change(&task.id)
    };
    update_task(tx, actor, update, task.revision, now)?;
    *task = Task::find(tx, &task.id)?;
    Ok(())
}

/// Moves the task to the top of another column.
pub(super) fn move_to(
    tx: &Transaction<'_>,
    actor: &Actor,
    task: &mut Task,
    status: TaskStatus,
    now: i64,
) -> AppResult<()> {
    if task.status == status.as_str() {
        return Ok(());
    }
    let place = TaskMove {
        task_id: task.id.clone(),
        status,
        position: None,
        before_task_id: None,
        after_task_id: None,
    };
    move_task(tx, actor, place, task.revision, now)?;
    *task = Task::find(tx, &task.id)?;
    Ok(())
}

pub(super) fn comment(
    tx: &Transaction<'_>,
    actor: &Actor,
    task_id: &str,
    words: &str,
    now: i64,
) -> AppResult<()> {
    let content = clean(words, COMMENT_MAX);
    if crate::text::is_blank(&content) {
        return Ok(());
    }
    let comment = CommentCreate {
        task_id: task_id.to_owned(),
        content,
        reply_to_id: None,
        mentions: Vec::new(),
    };
    create_comment(tx, actor, comment, now)?;
    Ok(())
}

/// What Claude Code says about a subagent it is about to start.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Wanted<'a> {
    pub subagent_type: &'a str,
    pub name: &'a str,
    pub description: &'a str,
    pub prompt: &'a str,
}

/// Picks the agent who plays a new subagent: the one it is started as, by its
/// handle or by a role such as `qa`, the one the task is assigned to, one that
/// is named, or else the free agent of the team whose kind of work fits best.
/// A lead gets work of its own only in a team without others.
pub(super) fn choose(
    connection: &Connection,
    agents: &[Agent],
    team_id: &str,
    task: Option<&Task>,
    wanted: Wanted<'_>,
) -> AppResult<Agent> {
    let handle = |agent: &&Agent| agent.handle.eq_ignore_ascii_case(wanted.subagent_type);
    if let Some(agent) = agents.iter().find(handle) {
        return Ok(agent.clone());
    }
    let mut open = connection.prepare_cached(
        "SELECT COUNT(*) FROM office_runs WHERE agent_id=?1 AND ended_at IS NULL",
    )?;
    // From the last seat to the first, because the last of equals wins below.
    let mut team: Vec<(&Agent, i64)> = Vec::new();
    for agent in agents.iter().rev() {
        if agent.team_id == team_id && !agent.is_lead() {
            let busy = open.query_row([&agent.id], |row| row.get(0))?;
            team.push((agent, busy));
        }
    }
    let role = fold(wanted.subagent_type);
    let role: Vec<&str> = words_in(&role).map(|(_, word)| word).collect();
    let by_role = team
        .iter()
        .map(|(agent, busy)| (fit(agent, &role), -busy, *agent))
        .filter(|(fits, ..)| *fits > 0)
        .max_by_key(|(fits, free, _)| (*fits, *free));
    if let Some((.., agent)) = by_role {
        return Ok(agent.clone());
    }
    if let Some(task) = task {
        let assigned = assignees(connection, &task.id)?;
        let theirs = |agent: &&Agent| !agent.is_lead() && assigned.contains(&agent.id);
        if let Some(agent) = agents.iter().find(theirs) {
            return Ok(agent.clone());
        }
    }
    let start: String = wanted.prompt.chars().take(80).collect();
    let naming = fold(&format!("{} {} {start}", wanted.name, wanted.description));
    let naming: Vec<&str> = words_in(&naming).map(|(_, word)| word).collect();
    let named = |agent: &&Agent| {
        let name = fold(&agent.name);
        let name: Vec<&str> = words_in(&name).map(|(_, word)| word).collect();
        !agent.is_lead()
            && !name.is_empty()
            && naming.windows(name.len()).any(|words| words == name)
    };
    if let Some(agent) = agents.iter().find(named) {
        return Ok(agent.clone());
    }

    let (title, details) = task.map_or(("", ""), |task| (&task.title, &task.description));
    let text: String = [title, wanted.description, details, wanted.prompt]
        .join(" ")
        .chars()
        .take(SEARCHED_CHARS)
        .collect();
    let text = fold(&text);
    let words: Vec<&str> = words_in(&text).map(|(_, word)| word).collect();
    // Fewer open runs first, then the better fit, then the lower seat.
    team.iter()
        .max_by_key(|(agent, busy)| (-busy, fit(agent, &words)))
        .map(|(agent, _)| *agent)
        .or_else(|| {
            let lead = |agent: &&Agent| agent.team_id == team_id && agent.is_lead();
            agents.iter().find(lead)
        })
        .cloned()
        .ok_or(AppError::NotFound { resource: "office" })
}

/// How well words, such as those of a task, fit an agent's kind of work and
/// role.
fn fit(agent: &Agent, words: &[&str]) -> i64 {
    let kind = Kind::parse(&agent.kind).map_or(&[][..], Kind::words);
    let role = fold(&agent.role);
    let role: Vec<&str> = words_in(&role)
        .map(|(_, word)| word)
        .filter(|word| word.len() > 2 && !COMMON_IN_ROLES.contains(word))
        .collect();
    let count = |known: &[&str]| known.iter().filter(|word| words.contains(word)).count() as i64;
    count(kind) + 2 * count(&role)
}

/// What a subagent reads instead of the lead's short prompt: who it is, its
/// task and how to report.
pub(super) fn prompt_for(
    connection: &Connection,
    project: &str,
    agent: &Agent,
    task: &Task,
    notes: &str,
) -> AppResult<String> {
    let mut prompt = format!(
        "You are {}, {} in the \"{project}\" office.",
        agent.name, agent.role
    );
    if !agent.brief.is_empty() {
        prompt.push(' ');
        prompt.push_str(&agent.brief);
    }
    prompt.push_str(&format!("\n\nTask #{}: {}", task.number, task.title));
    if !task.description.is_empty() {
        prompt.push('\n');
        prompt.push_str(&task.description);
    }
    let steps = connection
        .prepare_cached(
            "SELECT title FROM task_checklist_items WHERE task_id=?1 AND done=0 ORDER BY position",
        )?
        .query_map([&task.id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for step in steps {
        prompt.push_str("\n- [ ] ");
        prompt.push_str(&step);
    }
    if !notes.is_empty() && notes != task.description {
        prompt.push_str("\n\nFrom your lead: ");
        prompt.push_str(notes);
    }
    if let Some(report) = last_report(connection, &task.id)? {
        prompt.push_str("\n\nThe report on this task before you: ");
        prompt.push_str(&report);
    }
    prompt.push_str(&format!(
        "\n\nWork only on this task. If you find other work, add it with create_task. \
         End with a report of at most 5 short sentences that starts with #{}: what you changed, \
         what you checked, what is left.",
        task.number
    ));
    Ok(prompt)
}

/// The start of the last report on a task that an agent worked on before.
fn last_report(connection: &Connection, task_id: &str) -> AppResult<Option<String>> {
    let report: Option<String> = connection
        .prepare_cached(
            "SELECT c.content FROM comments c JOIN users u ON u.id=c.author_id
             WHERE c.task_id=?1 AND u.is_agent=1 AND c.deleted_at IS NULL
             ORDER BY c.created_at DESC,c.id DESC LIMIT 1",
        )?
        .query_row([task_id], |row| row.get(0))
        .optional()?;
    Ok(report.map(|report| super::model::shorten(&report, 600)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_number_starts_the_text() {
        for (text, number, rest) in [
            ("#12", 12, ""),
            ("  #12: also check phones", 12, "also check phones"),
            ("WEB-012 fix the login", 12, "fix the login"),
            ("web-7. Now", 7, "Now"),
            ("Task #3 — again", 3, "again"),
            ("#12\nWith details", 12, "With details"),
        ] {
            assert_eq!(leading_number(text, "WEB"), Some((number, rest)), "{text}");
        }
        for text in [
            "",
            "12",
            "#",
            "#0",
            "#12ab",
            "Fix #12",
            "WEB012",
            "APP-3",
            "#99999999999999999999",
            "WE",
            "ʻʻʻʻ",
        ] {
            assert_eq!(leading_number(text, "WEB"), None, "{text}");
        }
    }

    #[test]
    fn an_answer_names_the_tasks_that_are_done() {
        for (answer, numbers) in [
            ("The page works.\n\n#12 done", &[12][..]),
            ("The page works. #12, #13 done.", &[12, 13]),
            ("**#12 and #13 done**", &[12, 13]),
            ("- #12 done\n- WEB-013: Done!", &[12, 13]),
            ("Task #12 is done; #13 done, #14 done", &[12, 13, 14]),
        ] {
            assert_eq!(called_done(answer, "WEB"), numbers, "{answer}");
        }
        for answer in [
            "",
            "Done",
            "#12",
            "#12 done?",
            "#12 is not done",
            "#12 done after the tests",
            "I will set #12 done",
            "Once #12 is done, I start #13",
            "#12ab done",
            "APP-12 done",
        ] {
            assert!(called_done(answer, "WEB").is_empty(), "{answer}");
        }
    }
}
