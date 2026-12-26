-- An office shows a project's agents at work. An agent is an account of its
-- own, so tasks, comments and activity name it like a person. It works in one
-- project and never signs in: its password hash matches no password.
ALTER TABLE users ADD COLUMN is_agent INTEGER NOT NULL DEFAULT 0
    CHECK (is_agent IN (0, 1) AND NOT (is_agent = 1 AND is_admin = 1));

-- A project's office. `logo` is a small PNG, and `logo_tag` names its bytes in
-- the picture's address, so browsers keep a logo until it changes.
CREATE TABLE offices (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    accent TEXT NOT NULL,
    logo BLOB,
    logo_tag TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    CHECK ((logo IS NULL) = (logo_tag IS NULL))
) STRICT;

-- The teams of an office, one room each. Positions give their order and may
-- have gaps. The first team's lead is the project manager, who heads every
-- agent of the office.
CREATE TABLE office_teams (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES offices(project_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE (project_id, position)
) STRICT;

-- The agents. Seat 0 of a team is its lead's. `handle` names the agent in
-- Claude Code, `kind` picks what is on the desk, and `look_json` holds the
-- character's hair, clothes and so on, which only the browser reads.
CREATE TABLE office_agents (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES offices(project_id) ON DELETE CASCADE,
    team_id TEXT NOT NULL REFERENCES office_teams(id) ON DELETE CASCADE,
    seat INTEGER NOT NULL CHECK (seat >= 0),
    handle TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    look_json TEXT NOT NULL CHECK (json_valid(look_json)),
    model TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE (project_id, handle),
    UNIQUE (team_id, seat)
) STRICT;

-- Project folders whose Claude Code reports to the office. A row starts with
-- a one-time setup code. The setup script trades it for the key that the
-- folder keeps; only hashes of both are stored. A key acts for `user_id`, the
-- person who connected the folder.
CREATE TABLE office_connections (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES offices(project_id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '',
    setup_hash TEXT UNIQUE,
    setup_expires_at INTEGER,
    key_hash TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    CHECK ((setup_hash IS NULL) <> (key_hash IS NULL)),
    CHECK ((setup_hash IS NULL) = (setup_expires_at IS NULL))
) STRICT;

CREATE INDEX office_connections_project_idx ON office_connections(project_id, created_at);
CREATE INDEX office_connections_user_idx ON office_connections(user_id);

-- Claude Code chats seen through a connection. A chat that started with
-- /office leads `team_id`; the newest one that asks takes the team.
CREATE TABLE office_chats (
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES office_connections(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    team_id TEXT REFERENCES office_teams(id) ON DELETE SET NULL,
    started_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ended_at INTEGER,
    UNIQUE (connection_id, session_id)
) STRICT;

CREATE UNIQUE INDEX office_chats_lead_idx ON office_chats(team_id)
    WHERE team_id IS NOT NULL AND ended_at IS NULL;

-- Maintenance finds old chats and messages here.
CREATE INDEX office_chats_age_idx ON office_chats(last_seen_at);

-- One piece of work of one agent: a Claude Code subagent, from the call that
-- started it to its end. `call_id` is Claude Code's ID of the call and
-- `worker_id` its ID of the subagent.
CREATE TABLE office_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES offices(project_id) ON DELETE CASCADE,
    chat_id TEXT REFERENCES office_chats(id) ON DELETE SET NULL,
    call_id TEXT NOT NULL,
    worker_id TEXT,
    agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped')),
    tokens INTEGER CHECK (tokens >= 0),
    tool_uses INTEGER CHECK (tool_uses >= 0),
    seconds INTEGER CHECK (seconds >= 0),
    UNIQUE (chat_id, call_id),
    CHECK ((ended_at IS NULL) = (outcome IS NULL))
) STRICT;

CREATE INDEX office_runs_agent_idx ON office_runs(agent_id, started_at);
CREATE INDEX office_runs_project_idx ON office_runs(project_id, started_at);
CREATE INDEX office_runs_task_idx ON office_runs(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX office_runs_open_idx ON office_runs(chat_id, worker_id) WHERE ended_at IS NULL;

-- What is said in the office: a person's order to a team, a team's answer to
-- the people, and talk from one team to another. `team_id` is the team that
-- gets it, or for an answer the team that gives it. A Claude Code chat takes
-- only the words of the person who connected it, `person_id`, so nobody
-- else's words run on that person's computer. `taken_at` is when it did.
CREATE TABLE office_messages (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES offices(project_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('order', 'answer', 'talk')),
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    team_id TEXT NOT NULL REFERENCES office_teams(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    taken_at INTEGER
) STRICT;

CREATE INDEX office_messages_feed_idx ON office_messages(project_id, id);
CREATE INDEX office_messages_waiting_idx ON office_messages(team_id, person_id, id)
    WHERE taken_at IS NULL;

CREATE INDEX office_messages_age_idx ON office_messages(created_at);
