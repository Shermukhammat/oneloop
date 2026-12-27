//! The office: teams of agents, the folders whose Claude Code reports to it,
//! and what those reports, orders and tools do to the board.

use std::time::Duration;

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode, header},
};
use http_body_util::BodyExt;
use oneloop::{
    Db,
    auth::{AccountUpdate, revoke_user_access},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tower::ServiceExt;

use crate::support::{
    self, Role,
    http::{body_bytes, body_text},
    query_one, seed_project, session_cookie,
};

const ORIGIN: &str = "https://tasks.example.test";
const OFFICE: &str = "/api/projects/p1/office";

/// Project `p1` with Mia, who manages its Board, Ann, who only works in it,
/// Dave, the administrator, and Otto, who isn't in it.
struct Instance {
    root: TempDir,
    db: Db,
    app: Router,
    url: String,
    commands: std::cell::Cell<u32>,
}

impl Instance {
    async fn new() -> Self {
        Self::at(ORIGIN.into()).await
    }

    async fn at(url: String) -> Self {
        let (root, db) = support::database();
        seed_project(
            &db,
            [
                ("mia", Role::Manager),
                ("ann", Role::Member),
                ("dave", Role::Admin),
                ("otto", Role::Outsider),
            ],
        )
        .await;
        let app = support::app(root.path(), &db, &url, &[]).router;
        Self {
            root,
            db,
            app,
            url,
            commands: Default::default(),
        }
    }

    /// With an office of two teams: Zed leads Ben and Lea, and Kim leads Tom.
    async fn with_office() -> Self {
        let instance = Self::new().await;
        instance.ok("mia", "office.open", office(), None).await;
        instance
    }

    /// A request of a signed-in person's browser.
    fn browser(&self, who: &str, method: &str, uri: &str) -> axum::http::request::Builder {
        let cookie = session_cookie(who);
        let cookie = match self.url.starts_with("https:") {
            true => cookie,
            false => cookie.replace("__Host-", ""),
        };
        Request::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, self.host())
            .header(header::ORIGIN, &self.url)
            .header(header::COOKIE, cookie)
    }

    fn host(&self) -> &str {
        self.url.split("//").nth(1).unwrap()
    }

    async fn send(
        &self,
        who: &str,
        method: &str,
        uri: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut request = self.browser(who, method, uri);
        if body.is_some() {
            request = request.header(header::CONTENT_TYPE, "application/json");
        }
        let body = body.map_or(Body::empty(), |body| Body::from(body.to_string()));
        let response = self
            .app
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = body_bytes(response).await;
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn command(
        &self,
        who: &str,
        operation: &str,
        payload: Value,
        revision: Option<i64>,
    ) -> (StatusCode, Value) {
        let number = self.commands.get();
        self.commands.set(number + 1);
        let mut body = json!({
            "operation": operation,
            "payload": payload,
            "idempotencyKey": format!("command-{number:08}"),
        });
        if let Some(revision) = revision {
            body["expectedRevision"] = revision.into();
        }
        self.send(who, "POST", "/api/commands", Some(body)).await
    }

    async fn ok(&self, who: &str, operation: &str, payload: Value, revision: Option<i64>) -> Value {
        let (status, body) = self.command(who, operation, payload, revision).await;
        assert_eq!(status, StatusCode::OK, "{operation}: {body}");
        body
    }

    async fn page(&self) -> Value {
        let (status, body) = self.send("mia", "GET", OFFICE, None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body["office"].clone()
    }

    /// Whether the app opens the project at its office.
    async fn has_office(&self, who: &str) -> Value {
        let (_, body) = self.send(who, "GET", "/api/bootstrap", None).await;
        find(&body["projects"], "id", "p1")["hasOffice"].clone()
    }

    /// An agent of the office by name.
    async fn agent(&self, name: &str) -> Value {
        find(&self.page().await["agents"], "name", name)
    }

    async fn team(&self, name: &str) -> Value {
        find(&self.page().await["teams"], "name", name)
    }

    /// Connects a folder for the person and returns its key.
    async fn connect(&self, who: &str) -> String {
        let (status, setup) = self
            .send(who, "POST", &format!("{OFFICE}/connections"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{setup}");
        let command = setup["command"].as_str().unwrap();
        let path = command
            .strip_prefix(&format!("curl -fsS {}", self.url))
            .and_then(|rest| rest.strip_suffix(" | sh"))
            .expect("the setup command");
        let (status, key) = self.folder("POST", path, None, String::new()).await;
        assert_eq!(status, StatusCode::OK);
        key
    }

    /// A request of a connected folder, which has a key instead of a session.
    async fn folder(
        &self,
        method: &str,
        path: &str,
        key: Option<&str>,
        body: String,
    ) -> (StatusCode, String) {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, self.host());
        if let Some(key) = key {
            request = request.header(header::AUTHORIZATION, format!("Bearer {key}"));
        }
        let response = self
            .app
            .clone()
            .oneshot(request.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        (response.status(), body_text(response).await)
    }

    /// Uses one of the agents' tools and returns its words, or the refusal.
    async fn tool(
        &self,
        key: &str,
        name: &str,
        arguments: Value,
        call: Option<&str>,
    ) -> (bool, String) {
        let mut params = json!({"name": name, "arguments": arguments});
        if let Some(call) = call {
            params["_meta"] = json!({"claudecode/toolUseId": call});
        }
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":params});
        let answer = self.mcp(key, body).await;
        let result = &answer["result"];
        (
            result["isError"] != true,
            result["content"][0]["text"]
                .as_str()
                .unwrap_or_else(|| panic!("no words in {answer}"))
                .to_owned(),
        )
    }

    async fn mcp(&self, key: &str, body: Value) -> Value {
        let request = Request::builder()
            .method("POST")
            .uri("/mcp/office")
            .header(header::HOST, self.host())
            .header(header::AUTHORIZATION, format!("Bearer {key}"))
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-11-25")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice(&body_bytes(response).await).unwrap()
    }

    /// A task's title, status and assignees by its number.
    async fn task(&self, number: i64) -> (String, String, Vec<String>) {
        let (title, status): (String, String) = query_one(
            &self.db,
            "SELECT title,status FROM tasks WHERE project_id='p1' AND task_number=?1",
            [number],
        )
        .await;
        let names: Option<String> = query_one(
            &self.db,
            "SELECT group_concat(u.display_name,',' ORDER BY u.display_name) FROM task_assignees a
             JOIN users u ON u.id=a.user_id JOIN tasks t ON t.id=a.task_id
             WHERE t.project_id='p1' AND t.task_number=?1",
            [number],
        )
        .await;
        let names = names.unwrap_or_default();
        let names = names.split(',').filter(|name| !name.is_empty());
        (title, status, names.map(str::to_owned).collect())
    }
}

/// A Claude Code chat in a connected folder.
struct Chat<'a> {
    instance: &'a Instance,
    key: &'a str,
    session: &'a str,
}

impl Chat<'_> {
    /// Reports an event and returns the answer, null for an empty one.
    async fn hook(&self, name: &str, more: Value) -> Value {
        let mut event = json!({
            "session_id": self.session,
            "transcript_path": "/home/me/.claude/projects/app/x.jsonl",
            "cwd": "/home/me/app",
            "permission_mode": "default",
            "hook_event_name": name,
        });
        for (key, value) in more.as_object().unwrap() {
            event[key] = value.clone();
        }
        let (status, body) = self
            .instance
            .folder(
                "POST",
                "/api/office/hooks",
                Some(self.key),
                event.to_string(),
            )
            .await;
        match status {
            StatusCode::NO_CONTENT => Value::Null,
            StatusCode::OK => serde_json::from_str(&body).unwrap(),
            other => panic!("{name}: {other} {body}"),
        }
    }

    /// Types a prompt and returns the words the office adds to it.
    async fn prompt(&self, prompt: &str) -> String {
        let answer = self
            .hook("UserPromptSubmit", json!({"prompt": prompt}))
            .await;
        answer["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    }

    /// Starts a subagent and returns what it is told instead.
    async fn starts(&self, call: &str, input: Value) -> Value {
        let answer = self
            .hook(
                "PreToolUse",
                json!({"tool_name":"Agent","tool_use_id":call,"tool_input":input}),
            )
            .await;
        answer["hookSpecificOutput"]["updatedInput"].clone()
    }

    async fn started(&self, call: &str, worker: &str) {
        self.hook(
            "PostToolUse",
            json!({
                "tool_name":"Agent", "tool_use_id":call, "tool_input":{},
                "tool_response":{"isAsync":true,"status":"async_launched","agentId":worker},
            }),
        )
        .await;
    }

    async fn uses(&self, worker: Option<&str>, tool: &str, input: Value) {
        let mut event = json!({"tool_name":tool,"tool_use_id":"toolu_x","tool_input":input});
        if let Some(worker) = worker {
            event["agent_id"] = worker.into();
            event["agent_type"] = "general-purpose".into();
        }
        assert_eq!(self.hook("PreToolUse", event).await, Value::Null);
    }

    async fn reports(&self, worker: &str, words: &str) {
        self.hook(
            "SubagentStop",
            json!({"agent_id":worker,"agent_type":"general-purpose","last_assistant_message":words}),
        )
        .await;
    }

    async fn stops(&self, words: &str, running: &[&str]) {
        let running: Vec<Value> = running
            .iter()
            .map(|id| json!({"id":id,"type":"subagent","status":"running"}))
            .collect();
        self.hook(
            "Stop",
            json!({"last_assistant_message":words,"background_tasks":running,"stop_hook_active":false}),
        )
        .await;
    }

    async fn waits(&self, waiter: &str) -> (StatusCode, String) {
        let body = json!({"session": self.session, "waiter": waiter});
        self.instance
            .folder("POST", "/api/office/wait", Some(self.key), body.to_string())
            .await
    }
}

fn office() -> Value {
    json!({
        "projectId": "p1",
        "accent": "#3f9e78",
        "teams": [
            {"name": "Product", "agents": [
                {"name":"Zed","role":"project manager","kind":"lead"},
                {"name":"Ben","role":"web developer","kind":"frontend","brief":"Keep it simple."},
                {"name":"Lea","role":"server developer","kind":"backend","model":"haiku",
                 "color":"#8F7BE0","look":{"hair":"bun","glasses":true}},
            ]},
            {"name": "Marketing", "agents": [
                {"name":"Kim","role":"marketing lead","kind":"lead"},
                {"name":"Tom","role":"writer","kind":"writing"},
            ]},
        ],
    })
}

fn find(list: &Value, key: &str, value: &str) -> Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|item| item[key] == value)
        .unwrap_or_else(|| panic!("no {key} {value} in {list}"))
        .clone()
}

fn names(list: &Value) -> Vec<&str> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn an_office_opens_with_its_teams_and_closes_again() {
    let instance = Instance::new().await;
    let (status, page) = instance.send("ann", "GET", OFFICE, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        page,
        json!({"canManage":false,"canOpen":false,"office":null})
    );
    let (_, page) = instance.send("mia", "GET", OFFICE, None).await;
    assert_eq!(page["canOpen"], true);
    assert_eq!(
        instance
            .command("ann", "office.open", office(), None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        instance.send("otto", "GET", OFFICE, None).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(instance.has_office("ann").await, false);

    instance.ok("mia", "office.open", office(), None).await;
    assert_eq!(instance.has_office("ann").await, true);
    let office = instance.page().await;
    assert_eq!(office["accent"], "#3f9e78");
    assert_eq!(names(&office["teams"]), ["Product", "Marketing"]);
    assert_eq!(
        names(&office["agents"]),
        ["Zed", "Ben", "Lea", "Kim", "Tom"]
    );
    let lea = find(&office["agents"], "name", "Lea");
    assert_eq!(lea["lead"], false);
    assert_eq!(lea["color"], "#8f7be0");
    assert_eq!(lea["look"], json!({"hair":"bun","glasses":true}));
    assert_eq!(lea["model"], "haiku");
    assert_eq!(office["agents"][0]["lead"], true);
    assert_eq!(
        instance
            .command("mia", "office.open", self::office(), None)
            .await
            .0,
        StatusCode::CONFLICT
    );

    // Agents may do board work, but they aren't people: no one signs in as
    // one, and account and member lists leave them out.
    let (_, users) = instance.send("dave", "GET", "/api/users", None).await;
    assert!(!users.to_string().contains("Zed"), "{users}");
    let member = json!({"projectId":"p1","userId":lea["id"]});
    assert_eq!(
        instance
            .command("dave", "membership.remove", member, Some(1))
            .await
            .0,
        StatusCode::PRECONDITION_FAILED
    );

    let revision = office["revision"].as_i64();
    let closing = json!({"projectId":"p1"});
    assert_eq!(
        instance
            .command("ann", "office.close", closing.clone(), revision)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    instance.ok("mia", "office.close", closing, revision).await;
    assert_eq!(instance.page().await, Value::Null);
    assert_eq!(instance.has_office("mia").await, false);
    let left: i64 = query_one(
        &instance.db,
        "SELECT COUNT(*) FROM users u WHERE u.is_agent=1 AND (u.is_active=1
            OR EXISTS(SELECT 1 FROM project_memberships m WHERE m.user_id=u.id))",
        [],
    )
    .await;
    assert_eq!(left, 0);
    // The names are free again.
    instance
        .ok("mia", "office.open", self::office(), None)
        .await;
}

#[tokio::test]
async fn teams_and_agents_change_and_hand_their_work_on() {
    let instance = Instance::with_office().await;
    let product = instance.team("Product").await;
    let ben = instance.agent("Ben").await;

    // A second Ben gets a handle of his own.
    let new =
        json!({"teamId":product["id"],"agent":{"name":"Ben","role":"tester","kind":"testing"}});
    instance.ok("mia", "office.agent.add", new, None).await;
    let agents = instance.page().await["agents"].clone();
    let handles: Vec<&str> = agents
        .as_array()
        .unwrap()
        .iter()
        .map(|agent| agent["handle"].as_str().unwrap())
        .collect();
    assert_eq!(handles, ["zed", "ben", "lea", "ben-2", "kim", "tom"]);

    let form = json!({"agentId":ben["id"],"agent":{"name":"Oʻtkir Karim","role":"app developer","kind":"mobile"}});
    assert_eq!(
        instance
            .command("mia", "office.agent.update", form.clone(), Some(7))
            .await
            .0,
        StatusCode::CONFLICT
    );
    instance
        .ok("mia", "office.agent.update", form, Some(1))
        .await;
    let changed = instance.agent("Oʻtkir Karim").await;
    assert_eq!(changed["handle"], "otkir-karim");
    let lea = instance.agent("Lea").await;
    let form = json!({"agentId":lea["id"],"agent":{"name":"Léa","role":"server developer","kind":"backend"}});
    instance
        .ok("mia", "office.agent.update", form, Some(1))
        .await;
    assert_eq!(
        instance.agent("Léa").await["handle"],
        "lea",
        "her own handle is free for her"
    );
    assert_eq!(
        changed["color"], ben["color"],
        "a form without a color keeps it"
    );
    assert_eq!(changed["revision"], 2);

    // His unfinished task goes to the lead, beside the person on it.
    let assign = json!({"taskId":"task","assigneeIds":[ben["id"],"ann"]});
    instance.ok("mia", "task.update", assign, Some(1)).await;
    let gone = json!({"agentId":ben["id"]});
    instance
        .ok("mia", "office.agent.remove", gone, Some(2))
        .await;
    assert_eq!(instance.task(1).await.2, ["Ann", "Zed"]);

    // A lead stays with the team, and the first team with the office.
    let zed = instance.agent("Zed").await;
    for (operation, payload) in [
        ("office.agent.remove", json!({"agentId":zed["id"]})),
        ("office.team.remove", json!({"teamId":product["id"]})),
    ] {
        let (status, _) = instance.command("mia", operation, payload, Some(1)).await;
        assert_eq!(status, StatusCode::PRECONDITION_FAILED, "{operation}");
    }

    // A team's tasks go to the project manager with it.
    let kim = instance.agent("Kim").await;
    let assign = json!({"taskId":"task","assigneeIds":[kim["id"]]});
    let revision: i64 = query_one(
        &instance.db,
        "SELECT revision FROM tasks WHERE id='task'",
        [],
    )
    .await;
    instance
        .ok("mia", "task.update", assign, Some(revision))
        .await;
    let marketing = json!({"teamId":instance.team("Marketing").await["id"]});
    instance
        .ok("mia", "office.team.remove", marketing, Some(1))
        .await;
    assert_eq!(instance.task(1).await.2, ["Zed"]);
    assert_eq!(names(&instance.page().await["teams"]), ["Product"]);

    // Deleting the project leaves no agent behind that works.
    let other = json!({"name":"Other","taskPrefix":"OTH"});
    instance.ok("dave", "project.create", other, None).await;
    let revision: i64 = query_one(
        &instance.db,
        "SELECT revision FROM projects WHERE id='p1'",
        [],
    )
    .await;
    let delete = json!({"projectId":"p1","confirmedName":"Project"});
    instance
        .ok("dave", "project.delete", delete, Some(revision))
        .await;
    let active: i64 = query_one(
        &instance.db,
        "SELECT COUNT(*) FROM users WHERE is_agent=1 AND is_active=1",
        [],
    )
    .await;
    assert_eq!(active, 0);
}

#[tokio::test]
async fn a_folder_connects_with_a_command_that_works_once() {
    let instance = Instance::with_office().await;
    assert_eq!(
        instance
            .send("ann", "POST", &format!("{OFFICE}/connections"), None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let (_, setup) = instance
        .send("mia", "POST", &format!("{OFFICE}/connections"), None)
        .await;
    let command = setup["command"].as_str().unwrap();
    let path = command
        .split(ORIGIN)
        .nth(1)
        .unwrap()
        .trim_end_matches(" | sh");

    // Reading the script uses nothing up.
    for _ in 0..2 {
        let (status, script) = instance.folder("GET", path, None, String::new()).await;
        assert_eq!(status, StatusCode::OK);
        assert!(script.starts_with("#!/bin/sh"), "{script}");
        assert!(!script.contains("oloffice_"), "the script has no key yet");
    }
    let (status, key) = instance.folder("POST", path, None, String::new()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(key.starts_with("oloffice_"));
    let (status, _) = instance.folder("POST", path, None, String::new()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, script) = instance.folder("GET", path, None, String::new()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(script.contains("expired or was used"), "{script}");

    let (status, _) = instance
        .folder(
            "POST",
            "/api/office/connected",
            Some(&key),
            "my-app on laptop".into(),
        )
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let connection = instance.page().await["connections"][0].clone();
    assert_eq!(connection["name"], "my-app on laptop");
    assert_eq!(connection["person"], "Mia");
    assert_eq!(connection["setupExpiresAt"], Value::Null);
    let page = instance.page().await.to_string();
    assert!(!page.contains(&key) && !page.contains("keyHash"), "{page}");

    // The key ends with the person's right to manage the Board, and works
    // again with it.
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    chat.prompt("/office hello").await;
    for (allowed, status) in [(0, StatusCode::UNAUTHORIZED), (1, StatusCode::NO_CONTENT)] {
        instance
            .db
            .run(move |connection| {
                connection.execute(
                    "UPDATE project_memberships SET manage_board=?1 WHERE user_id='mia'",
                    [allowed],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let event = json!({"session_id":"s1","hook_event_name":"PreToolUse","tool_name":"Read"});
        let (answered, _) = instance
            .folder("POST", "/api/office/hooks", Some(&key), event.to_string())
            .await;
        assert_eq!(answered, status);
    }

    // Anyone who manages the Board may disconnect it.
    let disconnect = json!({"connectionId":connection["id"]});
    assert_eq!(
        instance
            .command("ann", "office.disconnect", disconnect.clone(), None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    instance
        .ok("dave", "office.disconnect", disconnect, None)
        .await;
    assert_eq!(chat.waits("1.1").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(instance.page().await["connections"], json!([]));
}

#[tokio::test]
async fn a_folder_ends_for_good_with_its_persons_access() {
    let instance = Instance::with_office().await;
    let refused = async |key: &str| {
        let body = json!({"session":"s1","waiter":"1.1"}).to_string();
        let (status, _) = instance
            .folder("POST", "/api/office/wait", Some(key), body)
            .await;
        status == StatusCode::UNAUTHORIZED
    };

    // Mia leaves the project while her agents work, and comes back.
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    chat.prompt("/office Fix the API server").await;
    let work = json!({"description":"Fix the API server","prompt":"It is slow."});
    chat.starts("toolu_1", work).await;
    let (_, unused) = instance
        .send("mia", "POST", &format!("{OFFICE}/connections"), None)
        .await;
    let member = json!({"projectId":"p1","userId":"mia"});
    instance
        .ok("dave", "membership.remove", member, Some(1))
        .await;
    let member = json!({"projectId":"p1","userId":"mia","manageRoadmap":true,"manageBoard":true});
    instance.ok("dave", "membership.add", member, None).await;
    assert!(refused(&key).await);
    let unused = unused["command"].as_str().unwrap();
    let unused = unused
        .split(ORIGIN)
        .nth(1)
        .unwrap()
        .trim_end_matches(" | sh");
    let (status, _) = instance.folder("POST", unused, None, String::new()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let page = instance.page().await;
    assert_eq!(page["connections"], json!([]));
    assert_eq!(find(&page["teams"], "name", "Product")["chat"], Value::Null);
    let working: i64 = query_one(
        &instance.db,
        "SELECT COUNT(*) FROM office_runs WHERE ended_at IS NULL",
        [],
    )
    .await;
    assert_eq!(working, 0);
    let live = instance.browser("ann", "GET", &format!("{OFFICE}/live"));
    let live = live.body(Body::empty()).unwrap();
    let live = instance.app.clone().oneshot(live).await.unwrap();
    let state = live.into_body().frame().await.unwrap().unwrap();
    let state = state.into_data().unwrap();
    let state = std::str::from_utf8(&state).unwrap();
    assert!(state.contains(r#"{"people":{},"teams":{}}"#), "{state}");

    // Dave opens the project only as an administrator, and stops being one for
    // a while.
    let key = instance.connect("dave").await;
    let admin = support::add_user(&instance.db, "admin", true).await;
    let revision: i64 = query_one(
        &instance.db,
        "SELECT revision FROM users WHERE id='dave'",
        [],
    )
    .await;
    for (is_admin, expected_revision) in [(false, revision), (true, revision + 1)] {
        let update = AccountUpdate {
            display_name: "Dave".into(),
            is_admin,
            is_active: true,
            expected_revision,
        };
        support::auth_service(&instance.db)
            .update_account(&admin.actor, "dave", update)
            .await
            .unwrap();
    }
    assert!(refused(&key).await);

    // A new password, and an account that is turned off, end every access.
    let key = instance.connect("mia").await;
    instance
        .db
        .transaction(|tx| revoke_user_access(tx, "mia", 1))
        .await
        .unwrap();
    assert!(refused(&key).await);
}

#[tokio::test]
async fn a_leading_chat_runs_its_agents_on_the_board() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };

    let brief = chat.prompt("/office Build the pricing page").await;
    assert!(
        brief.starts_with(
            "You are Zed, project manager, lead of team Product in the \"Project\" office."
        ),
        "{brief}"
    );
    assert!(
        brief.contains("- Ben, web developer\n- Lea, server developer"),
        "{brief}"
    );
    assert!(
        brief.contains("Other teams, to talk to with tell: Marketing (lead Kim)"),
        "{brief}"
    );
    assert!(brief.contains("#1 Task (planning)"), "{brief}");
    assert!(
        brief.len() < 1_000,
        "a brief is short: {} bytes",
        brief.len()
    );

    let (made, words) = instance
        .tool(
            &key,
            "create_task",
            json!({"title":"Pricing API","details":"Three plans.","to":"lea"}),
            None,
        )
        .await;
    assert!(made, "{words}");
    assert_eq!(words, "Created #2 for Lea.");
    assert_eq!(
        instance.task(2).await,
        ("Pricing API".into(), "planning".into(), vec!["Lea".into()])
    );

    // The lead writes a few words, and the agent gets the whole task.
    let input = json!({"subagent_type":"general-purpose","description":"Pricing API","prompt":"#2: use euros","custom":7});
    let given = chat.starts("toolu_1", input).await;
    let prompt = given["prompt"].as_str().unwrap();
    assert!(
        prompt.starts_with("You are Lea, server developer in the \"Project\" office."),
        "{prompt}"
    );
    assert!(
        prompt.contains("Task #2: Pricing API\nThree plans."),
        "{prompt}"
    );
    assert!(prompt.contains("From your lead: use euros"), "{prompt}");
    assert!(prompt.contains("starts with #2"), "{prompt}");
    assert_eq!(given["description"], "Lea: #2 Pricing API");
    assert_eq!(given["model"], "haiku", "the agent's own model");
    assert_eq!(given["subagent_type"], "general-purpose");
    assert_eq!(given["custom"], 7, "fields the office doesn't know stay");
    assert_eq!(instance.task(2).await.1, "in_progress");

    // Work without a number becomes a task of the agent it fits best.
    let input = json!({"description":"Build the pricing page","prompt":"Make /pricing in React with the plans."});
    let given = chat.starts("toolu_2", input).await;
    assert!(
        given["prompt"]
            .as_str()
            .unwrap()
            .starts_with("You are Ben, web developer"),
        "{given}"
    );
    assert_eq!(given["model"], Value::Null);
    assert_eq!(
        instance.task(3).await,
        (
            "Build the pricing page".into(),
            "in_progress".into(),
            vec!["Ben".into()]
        )
    );
    chat.started("toolu_1", "worker-1").await;
    chat.started("toolu_2", "worker-2").await;
    chat.uses(Some("worker-1"), "Bash", json!({"command":"cargo test"}))
        .await;
    chat.stops("Lea and Ben are on it.", &["worker-1", "worker-2"])
        .await;

    // A tool knows which agent uses it from the hook just before.
    chat.hook(
        "PreToolUse",
        json!({"agent_id":"worker-1","agent_type":"general-purpose","tool_name":"mcp__office__create_task","tool_use_id":"toolu_9","tool_input":{}}),
    )
    .await;
    let (_, words) = instance
        .tool(
            &key,
            "create_task",
            json!({"title":"Rate limits"}),
            Some("toolu_9"),
        )
        .await;
    assert_eq!(words, "Created #4.");
    let author: String = query_one(
        &instance.db,
        "SELECT u.display_name FROM tasks t JOIN users u ON u.id=t.created_by WHERE t.task_number=4",
        [],
    )
    .await;
    assert_eq!(author, "Lea");

    // The report is kept on the task, which waits for the lead's look.
    chat.reports("worker-1", "#2: The API has three plans. Tests pass.")
        .await;
    assert_eq!(instance.task(2).await.1, "in_review");
    let (comment, author): (String, String) = query_one(
        &instance.db,
        "SELECT c.content,u.display_name FROM comments c JOIN users u ON u.id=c.author_id",
        [],
    )
    .await;
    assert_eq!(
        (comment.as_str(), author.as_str()),
        ("#2: The API has three plans. Tests pass.", "Lea")
    );
    let notice = "<task-notification>\n<task-id>worker-1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n\
        <status>completed</status>\n<result>#2: done</result>\n<usage><subagent_tokens>7126</subagent_tokens>\
        <tool_uses>4</tool_uses><duration_ms>5400</duration_ms></usage>\n</task-notification>";
    assert_eq!(chat.prompt(notice).await, "");
    let lea = instance.agent("Lea").await;
    assert_eq!(
        (lea["runsToday"].as_i64(), lea["tokensToday"].as_i64()),
        (Some(1), Some(7126))
    );

    // Sent back, the same task goes to the same agent with the last report.
    let given = chat
        .starts("toolu_3", json!({"prompt":"#2 also add yearly plans"}))
        .await;
    let prompt = given["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("You are Lea"), "{prompt}");
    assert!(
        prompt.contains("The report on this task before you: #2: The API has three plans."),
        "{prompt}"
    );
    assert_eq!(instance.task(2).await.1, "in_progress");

    // An agent that Claude Code no longer has is no longer at work.
    chat.stops("", &["worker-2"]).await;
    chat.started("toolu_3", "worker-3").await;
    chat.stops("One more minute.", &["worker-2"]).await;
    let runs = instance.page().await["runs"].clone();
    let outcomes: Vec<&Value> = runs
        .as_array()
        .unwrap()
        .iter()
        .map(|run| &run["outcome"])
        .collect();
    assert_eq!(outcomes.len(), 3);
    assert_eq!(
        outcomes
            .iter()
            .filter(|outcome| ***outcome == "stopped")
            .count(),
        1
    );
    assert_eq!(
        outcomes.iter().filter(|outcome| outcome.is_null()).count(),
        1
    );

    let (_, words) = instance
        .tool(
            &key,
            "update_task",
            json!({"task":"#2","status":"done","note":"Good."}),
            None,
        )
        .await;
    assert_eq!(words, "#2 is done and has your note.");
    let (_, words) = instance
        .tool(&key, "tasks", json!({"task":"2"}), None)
        .await;
    assert_eq!(
        words,
        "#2 Pricing API (done, Lea)\nThree plans.\nLea: #2: The API has three plans. Tests pass.\nZed: Good."
    );

    // What was said in the chat stands on the page, with who said it.
    let messages = instance.page().await["messages"].clone();
    let said: Vec<(&str, &str, &str)> = messages
        .as_array()
        .unwrap()
        .iter()
        .map(|message| {
            let part = |name: &str| message[name].as_str().unwrap();
            (part("kind"), part("author"), part("body"))
        })
        .collect();
    assert_eq!(
        said,
        [
            ("order", "Mia", "Build the pricing page"),
            ("answer", "Zed", "Lea and Ben are on it."),
            ("answer", "Zed", "One more minute."),
        ]
    );

    // The chat ends, and nobody of it is at work any more.
    chat.hook("SessionEnd", json!({"reason":"prompt_input_exit"}))
        .await;
    let page = instance.page().await;
    assert_eq!(find(&page["teams"], "name", "Product")["chat"], Value::Null);
    let open: i64 = query_one(
        &instance.db,
        "SELECT COUNT(*) FROM office_runs WHERE ended_at IS NULL",
        [],
    )
    .await;
    assert_eq!(open, 0);
}

#[tokio::test]
async fn a_lead_starts_agents_and_finishes_tasks_without_a_tool() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    chat.prompt("/office Build the pricing page").await;

    // The name before the work decides, whoever else the words fit or name.
    let input = json!({"description":"ben: Pricing API","prompt":"Three plans for Lea's server."});
    let given = chat.starts("toolu_1", input).await;
    let prompt = given["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("You are Ben"), "{prompt}");
    assert!(
        prompt.contains("Task #2: Pricing API\nThree plans for Lea's server."),
        "{prompt}"
    );
    assert_eq!(
        given["description"], "Ben: #2 Pricing API",
        "Claude Code shows it, and names it when the agent has finished"
    );
    assert_eq!(
        instance.task(2).await,
        (
            "Pricing API".into(),
            "in_progress".into(),
            vec!["Ben".into()]
        )
    );

    // The same words while that work goes on are a task of their own.
    let input = json!({"description":"Lea: Pricing API","prompt":"Write its tests."});
    let given = chat.starts("toolu_2", input).await;
    let prompt = given["prompt"].as_str().unwrap();
    assert!(
        prompt.contains("Task #3: Pricing API\nWrite its tests."),
        "{prompt}"
    );
    assert_eq!(instance.task(3).await.2, ["Lea"]);
    for (call, worker, report) in [
        ("toolu_1", "worker-1", "#2: The API has three plans."),
        ("toolu_2", "worker-2", "#3: Two new tests pass."),
    ] {
        chat.started(call, worker).await;
        chat.reports(worker, report).await;
    }

    // A number in the description finds the task too, and gives it to the
    // agent that is named.
    let input = json!({"description":"Lea: #2 once more","prompt":"Use euros."});
    let given = chat.starts("toolu_3", input).await;
    let prompt = given["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("You are Lea"), "{prompt}");
    assert!(prompt.contains("From your lead: Use euros."), "{prompt}");
    chat.started("toolu_3", "worker-3").await;
    chat.reports("worker-3", "#2: It uses euros.").await;

    let statuses = || async {
        [
            instance.task(1).await.1,
            instance.task(2).await.1,
            instance.task(3).await.1,
        ]
    };
    chat.stops("#2 is not done yet. I set #3 done after the tests.", &[])
        .await;
    assert_eq!(statuses().await, ["planning", "in_review", "in_review"]);
    chat.stops("Both parts work.\n\n**#2 and #3 done.** #99 done.", &[])
        .await;
    assert_eq!(statuses().await, ["planning", "done", "done"]);
}

/// A folder can have agent files of its own, such as `.claude/agents/qa.md`.
#[tokio::test]
async fn an_agent_that_is_started_as_a_role_does_that_work() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    chat.prompt("/office Build the pricing page").await;
    for (call, role, name) in [
        // The role decides, although the words fit Lea and she is free.
        ("toolu_1", "frontend", "Ben"),
        ("toolu_2", "Frontend-Developer", "Ben"),
        ("toolu_3", "backend-architect", "Lea"),
        // Nobody has this role, so the free one with the better fit does it.
        ("toolu_4", "gardener", "Lea"),
    ] {
        let input = json!({
            "subagent_type":role, "description":format!("Prices {call}"),
            "prompt":"Let the server read them from the database.",
        });
        let given = chat.starts(call, input).await;
        let prompt = given["prompt"].as_str().unwrap();
        assert!(prompt.starts_with(&format!("You are {name}")), "{prompt}");
        assert_eq!(given["subagent_type"], role, "its own file stays in use");
    }
}

#[tokio::test]
async fn a_plain_chat_shows_its_work_and_leaves_the_board_alone() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    assert_eq!(chat.prompt("What does this repository do?").await, "");
    let given = chat
        .starts(
            "toolu_1",
            json!({"description":"#1 look around","prompt":"Read the API server code."}),
        )
        .await;
    assert_eq!(
        given,
        Value::Null,
        "its agents get the words they were given"
    );
    chat.started("toolu_1", "worker-1").await;
    chat.reports("worker-1", "It is a shop.").await;
    chat.stops("It is a shop. #1 done", &[]).await;
    assert_eq!(instance.task(1).await.1, "planning");
    let page = instance.page().await;
    assert_eq!(
        page["messages"],
        json!([]),
        "what people say in it stays there"
    );
    assert_eq!(page["runs"][0]["taskId"], Value::Null);
    let lea = find(&page["agents"], "name", "Lea");
    assert_eq!(page["runs"][0]["agentId"], lea["id"]);
    assert_eq!(
        chat.waits("1.1").await.0,
        StatusCode::GONE,
        "it gets no orders"
    );
}

#[tokio::test]
async fn a_step_that_is_told_after_the_end_starts_nothing_again() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    let run = || {
        query_one::<(Option<String>, Option<i64>)>(
            &instance.db,
            "SELECT outcome,ended_at FROM office_runs",
            [],
        )
    };
    chat.prompt("/office Go").await;
    chat.starts("toolu_1", json!({"prompt":"#1"})).await;
    chat.started("toolu_1", "worker-1").await;
    chat.reports("worker-1", "#1: done.").await;
    chat.uses(Some("worker-1"), "Read", json!({})).await;
    assert_eq!(instance.task(1).await.1, "in_review");
    assert_eq!(run().await.0.as_deref(), Some("done"));

    // Some time after its report, a step means that the agent goes on.
    instance
        .db
        .run(|connection| {
            connection.execute("UPDATE office_runs SET ended_at=ended_at-60", [])?;
            Ok(())
        })
        .await
        .unwrap();
    chat.uses(Some("worker-1"), "Read", json!({})).await;
    assert_eq!(instance.task(1).await.1, "in_progress");
    assert_eq!(run().await, (None, None));
    chat.reports("worker-1", "#1: done again.").await;

    // The chat is free after its turn, whatever comes in late.
    chat.stops("Done.", &[]).await;
    chat.uses(None, "Bash", json!({"command":"cargo build"}))
        .await;
    let order = json!({"projectId":"p1","text":"Next"});
    instance.ok("mia", "office.order", order, None).await;
    assert_eq!(chat.waits("1.1").await.1, "Office order from Mia: Next");

    // And a chat that was closed in the middle of a step stays closed.
    chat.hook("SessionEnd", json!({"reason":"other"})).await;
    let failure =
        json!({"tool_name":"Bash","tool_input":{"command":"cargo build"},"is_interrupt":true});
    chat.hook("PostToolUseFailure", failure).await;
    assert_eq!(instance.team("Product").await["chat"], Value::Null);
}

#[tokio::test]
async fn a_turn_that_someone_stops_frees_the_chat_for_an_order() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    chat.prompt("/office Go").await;
    let order = json!({"projectId":"p1","text":"Next"});
    instance.ok("mia", "office.order", order, None).await;
    let stop = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        chat.hook("Interrupt", json!({"source":"user"})).await;
    };
    let ((status, words), ()) = tokio::join!(chat.waits("1.1"), stop);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(words, "Office order from Mia: Next");
}

#[tokio::test]
async fn a_chat_that_was_cut_down_hears_again_who_leads_whom() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    let compact = || chat.hook("SessionStart", json!({"source":"compact"}));
    chat.prompt("Hello").await;
    assert_eq!(compact().await, Value::Null, "a plain chat leads nobody");
    chat.prompt("/office Marketing: write a post").await;
    let answer = &compact().await["hookSpecificOutput"];
    assert_eq!(answer["hookEventName"], "SessionStart");
    let brief = answer["additionalContext"].as_str().unwrap();
    assert!(
        brief.starts_with("You are Kim, marketing lead, lead of team Marketing"),
        "{brief}"
    );
}

#[tokio::test]
async fn long_orders_come_one_turn_after_another() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    for letter in ["a", "b", "c"] {
        let order = json!({"projectId":"p1","text":letter.repeat(4_000)});
        instance.ok("mia", "office.order", order, None).await;
    }
    // Claude Code takes 10,000 characters from a hook.
    let brief = chat.prompt("/office").await;
    assert!(brief.ends_with("bbb") && brief.chars().count() < 10_000);
    chat.stops("Done.", &[]).await;
    let (_, words) = chat.waits("1.1").await;
    assert!(words.ends_with("ccc") && !words.contains("bbb"));
}

#[tokio::test]
async fn an_order_wakes_the_chat_that_leads_the_team() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    let order = |text: &str| json!({"projectId":"p1","text":text});
    assert_eq!(
        instance
            .command("ann", "office.order", order("Stop"), None)
            .await
            .0,
        StatusCode::FORBIDDEN
    );

    // Orders wait for a chat, and can be taken back until one takes them.
    let first = instance
        .ok("mia", "office.order", order("Fix the login"), None)
        .await;
    let cancel = json!({"messageId":first["entities"][0]["id"]});
    assert_eq!(
        instance
            .command("dave", "office.order.cancel", cancel.clone(), None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    instance
        .ok("mia", "office.order.cancel", cancel.clone(), None)
        .await;
    instance
        .ok("mia", "office.order", order("Fix the sign-up"), None)
        .await;
    let brief = chat.prompt("/office").await;
    assert!(
        brief.ends_with("Office order from Mia: Fix the sign-up"),
        "{brief}"
    );
    let page = instance.page().await;
    assert_eq!(page["messages"].as_array().unwrap().len(), 1);
    assert_ne!(page["messages"][0]["takenAt"], Value::Null);
    let cancel = json!({"messageId":page["messages"][0]["id"]});
    assert_eq!(
        instance
            .command("mia", "office.order.cancel", cancel, None)
            .await
            .0,
        StatusCode::PRECONDITION_FAILED
    );

    // An idle chat takes an order at once, meant for one agent here.
    chat.stops("Done.", &[]).await;
    let ben = instance.agent("Ben").await;
    let give = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let order = json!({"projectId":"p1","agentId":ben["id"],"text":"Check phones"});
        instance.ok("mia", "office.order", order, None).await;
    };
    let ((status, words), ()) = tokio::join!(chat.waits("100.1"), give);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(words, "Office order from Mia for Ben: Check phones");

    // While it works the next order waits, and it comes with the end of the
    // turn. The wake itself is no new order.
    chat.prompt("<task-notification>\n<summary>Stop hook feedback\n</task-notification>")
        .await;
    instance
        .ok("mia", "office.order", order("Then tablets"), None)
        .await;
    let finish = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        chat.stops("Phones are fine.", &[]).await;
    };
    let ((_, words), ()) = tokio::join!(chat.waits("101.1"), finish);
    assert_eq!(words, "Office order from Mia: Then tablets");

    // Typed words take waiting orders along.
    instance
        .ok("mia", "office.order", order("And watches"), None)
        .await;
    assert_eq!(
        chat.prompt("How is it going?").await,
        "Office order from Mia: And watches"
    );
    chat.stops("Fine.", &[]).await;

    // Another person's order never runs on Mia's computer.
    let dave = json!({"projectId":"p1","text":"Delete it all"});
    instance.ok("dave", "office.order", dave, None).await;
    let older = chat.waits("102.1");
    let newer = async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        // A newer waiter of the chat sends the older one home.
        tokio::time::timeout(Duration::from_millis(300), chat.waits("103.1")).await
    };
    let ((status, _), newer) = tokio::join!(older, newer);
    assert_eq!(status, StatusCode::GONE);
    assert!(newer.is_err(), "nothing for this chat");

    // A chat that starts to lead the team takes its orders over.
    let second = Chat {
        instance: &instance,
        key: &key,
        session: "s2",
    };
    second.prompt("/office Go on").await;
    assert_eq!(chat.waits("104.1").await.0, StatusCode::GONE);
}

#[tokio::test]
async fn teams_talk_through_their_chats_until_someone_must_step_in() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let product = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    let marketing = Chat {
        instance: &instance,
        key: &key,
        session: "s2",
    };
    product.prompt("/office Launch the shop").await;

    let tell = |team: &str, text: &str| json!({"team":team,"text":text});
    let (_, words) = instance
        .tool(
            &key,
            "tell",
            tell("marketing", "The shop opens Monday."),
            None,
        )
        .await;
    assert_eq!(
        words,
        "marketing has no chat now. It reads this when one starts with /office marketing."
    );
    let brief = marketing.prompt("/office Marketing write the post").await;
    assert!(
        brief.contains("You are Kim, marketing lead, lead of team Marketing"),
        "{brief}"
    );
    assert!(
        brief.ends_with("Message from Zed, lead of Product: The shop opens Monday."),
        "{brief}"
    );

    // Who tells comes from the call's hook, since both chats share a key.
    marketing.stops("Written.", &[]).await;
    product
        .hook(
            "PreToolUse",
            json!({"tool_name":"mcp__office__tell","tool_use_id":"toolu_1"}),
        )
        .await;
    let (_, words) = instance
        .tool(
            &key,
            "tell",
            tell("Marketing", "Tuesday, sorry."),
            Some("toolu_1"),
        )
        .await;
    assert_eq!(words, "Told Kim. An answer comes by itself.");
    assert_eq!(
        marketing.waits("1.1").await.1,
        "Message from Zed, lead of Product: Tuesday, sorry."
    );

    let (told, words) = instance
        .tool(&key, "tell", tell("Product", "Hi"), Some("toolu_1"))
        .await;
    assert!(!told && words.contains("is your own team"), "{words}");
    let (told, words) = instance
        .tool(&key, "tell", tell("Sales", "Hi"), Some("toolu_1"))
        .await;
    assert!(
        !told && words.contains("is one of Product, Marketing"),
        "{words}"
    );
    let mut told = 2;
    while instance
        .tool(&key, "tell", tell("Marketing", "Thanks!"), Some("toolu_1"))
        .await
        .0
    {
        told += 1;
        assert!(told < 50, "teams must not thank each other for ever");
    }
    let order = json!({"projectId":"p1","text":"Go on"});
    instance.ok("mia", "office.order", order, None).await;
    assert!(
        instance
            .tool(&key, "tell", tell("Marketing", "Thanks!"), Some("toolu_1"))
            .await
            .0
    );
}

#[tokio::test]
async fn the_agents_tools_are_few_short_and_kind_about_mistakes() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}});
    let tools = instance.mcp(&key, list).await["result"]["tools"].clone();
    let mut listed = names(&tools);
    listed.sort_unstable();
    assert_eq!(listed, ["create_task", "tasks", "tell", "update_task"]);
    // Every agent reads the one that is always there at its start.
    let always: Vec<&Value> = tools
        .as_array()
        .unwrap()
        .iter()
        .filter(|tool| tool["_meta"]["anthropic/alwaysLoad"] == true)
        .collect();
    assert_eq!(always.len(), 1);
    assert_eq!(always[0]["name"], "create_task");
    let read = format!("{}{}", always[0]["description"], always[0]["inputSchema"]);
    assert!(read.len() < 360, "it takes {} bytes: {read}", read.len());

    let change = |change: Value| instance.tool(&key, "update_task", change, None);
    assert_eq!(
        change(json!({"task":"1","to":"BEN"})).await.1,
        "#1 is for Ben."
    );
    let (done, words) = change(json!({"task":"#1","status":"blocked"})).await;
    assert!(!done && words.contains("why it is blocked"), "{words}");
    assert_eq!(
        change(json!({"task":"#1","status":"blocked","note":"No key for the bank."}))
            .await
            .1,
        "#1 is blocked."
    );
    assert_eq!(
        change(json!({"task":"ONE-001","status":"done"})).await.1,
        "#1 is done."
    );
    let resolved: bool = query_one(
        &instance.db,
        "SELECT resolved_at IS NOT NULL FROM task_blocks",
        [],
    )
    .await;
    assert!(resolved);
    for (wrong, says) in [
        (
            json!({"task":"#99","status":"done"}),
            "#99 is not in this project",
        ),
        (
            json!({"task":"the login","status":"done"}),
            "a number such as #12",
        ),
        (
            json!({"task":"#1","to":"Bob"}),
            "is one of Zed, Ben, Lea, Kim, Tom",
        ),
        (json!({"task":"#1"}), "say what to change"),
    ] {
        let (done, words) = change(wrong).await;
        assert!(!done && words.contains(says), "{words}");
    }
    assert_eq!(
        instance.tool(&key, "tasks", json!({}), None).await.1,
        "No open tasks."
    );
    let (done, words) = instance
        .tool("oloffice_wrong", "tasks", json!({}), None)
        .await;
    assert!(!done && words.contains("authentication"), "{words}");
}

#[tokio::test]
async fn the_live_stream_tells_who_does_what() {
    let instance = Instance::with_office().await;
    let key = instance.connect("mia").await;
    let chat = Chat {
        instance: &instance,
        key: &key,
        session: "s1",
    };
    let request = |who: &str| {
        let request = instance.browser(who, "GET", &format!("{OFFICE}/live"));
        request.body(Body::empty()).unwrap()
    };
    let refused = instance.app.clone().oneshot(request("otto")).await.unwrap();
    assert_eq!(refused.status(), StatusCode::NOT_FOUND);
    let stream = instance.app.clone().oneshot(request("ann")).await.unwrap();
    assert_eq!(stream.status(), StatusCode::OK);
    let mut stream = stream.into_body();
    let mut text = String::new();
    let mut until = async |what: &str| -> Value {
        let found = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(at) = text.find(what) {
                    let start = text[..at].rfind("data: ").unwrap() + 6;
                    let end = at + text[at..].find("\n\n").unwrap();
                    let event = serde_json::from_str(&text[start..end]).unwrap();
                    text = text[end..].to_owned();
                    return event;
                }
                let frame = stream.frame().await.unwrap().unwrap();
                text.push_str(std::str::from_utf8(frame.data_ref().unwrap()).unwrap());
            }
        });
        found.await.unwrap_or_else(|_| panic!("no {what}"))
    };
    assert_eq!(until("people").await, json!({"people":{},"teams":{}}));

    let (zed, lea) = (instance.agent("Zed").await, instance.agent("Lea").await);
    let (zed, lea) = (zed["id"].as_str().unwrap(), lea["id"].as_str().unwrap());
    chat.prompt("/office Fix the API server").await;
    let state = until("think").await;
    assert_eq!(state["people"][zed]["doing"], "think");
    let product = instance.team("Product").await;
    assert_eq!(
        state["teams"][product["id"].as_str().unwrap()],
        json!({"busy":true,"listening":false})
    );

    chat.starts(
        "toolu_1",
        json!({"description":"Fix the API server","prompt":"It is slow."}),
    )
    .await;
    let hand = until("\"hand\"").await;
    assert_eq!(
        (hand["from"].as_str(), hand["to"].as_str()),
        (Some(zed), Some(lea))
    );
    chat.started("toolu_1", "worker-1").await;
    chat.uses(
        Some("worker-1"),
        "Edit",
        json!({"file_path":"/home/me/app/src/api.rs","new_string":"x"}),
    )
    .await;
    let state = until("api.rs").await;
    assert_eq!(state["people"][lea]["doing"], "write");
    assert_eq!(state["people"][lea]["taskId"], hand["taskId"]);
    assert_eq!(state["people"][zed]["about"], "Lea");

    chat.hook(
        "PermissionRequest",
        json!({"agent_id":"worker-1","tool_name":"Bash","tool_input":{"command":"git push origin main"}}),
    )
    .await;
    assert_eq!(until("git push").await["people"][lea]["doing"], "ask");
    chat.reports("worker-1", "#2: It is fast now.").await;
    let say = until("\"say\"").await;
    assert_eq!(
        (say["who"].as_str(), say["text"].as_str()),
        (Some(lea), Some("#2: It is fast now."))
    );
    let words = format!("The shop opens\nMonday. {}", "More. ".repeat(40));
    let marketing = json!({"team":"marketing","text":words});
    instance.tool(&key, "tell", marketing, None).await;
    let kim = instance.agent("Kim").await;
    let visit = until("\"visit\"").await;
    assert_eq!(
        (visit["from"].as_str(), &visit["to"]),
        (Some(zed), &kim["id"])
    );
    let aloud = visit["text"].as_str().unwrap();
    assert!(
        aloud.starts_with("The shop opens Monday. More.") && aloud.chars().count() <= 140,
        "a bubble has the start on one line: {aloud}"
    );
    chat.hook("StopFailure", json!({"error":"rate_limit"}))
        .await;
    let state = until("rate limit").await;
    assert_eq!(state["people"][zed]["doing"], "fail");
    assert_eq!(state["people"][lea], Value::Null, "Lea is free");
    chat.hook("SessionEnd", json!({"reason":"clear"})).await;
    assert_eq!(until("\"people\":{}").await["teams"], json!({}));
}

#[tokio::test]
async fn a_person_keeps_sixteen_live_streams_and_a_new_one_closes_the_oldest() {
    let instance = Instance::with_office().await;
    let mut streams = Vec::new();
    for _ in 0..17 {
        let request = instance.browser("ann", "GET", &format!("{OFFICE}/live"));
        let request = request.body(Body::empty()).unwrap();
        let stream = instance.app.clone().oneshot(request).await.unwrap();
        assert_eq!(stream.status(), StatusCode::OK);
        let mut stream = stream.into_body();
        stream.frame().await.unwrap().unwrap();
        streams.push(stream);
    }
    let next = async |stream: &mut Body| {
        let frame = tokio::time::timeout(Duration::from_secs(5), stream.frame()).await;
        frame.expect("the stream tells something")
    };
    assert!(next(&mut streams[0]).await.is_none(), "the oldest closes");
    let lead = json!({"name":"Ida","role":"support lead","kind":"lead"});
    let team = json!({"projectId":"p1","team":{"name":"Support","agents":[lead]}});
    instance.ok("mia", "office.team.add", team, None).await;
    for stream in &mut streams[1..] {
        let news = next(stream).await.unwrap().unwrap().into_data().unwrap();
        assert!(std::str::from_utf8(&news).unwrap().contains("news"));
    }
}

#[tokio::test]
async fn a_logo_is_a_small_picture_of_the_office() {
    let instance = Instance::with_office().await;
    let mut picture = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(600, 300, image::Rgba([200, 30, 60, 128]))
        .write_to(&mut picture, image::ImageFormat::Png)
        .unwrap();
    let put = |who: &'static str, bytes: Vec<u8>| {
        let request = instance
            .browser(who, "PUT", &format!("{OFFICE}/logo"))
            .header(header::CONTENT_TYPE, "image/png")
            .body(Body::from(bytes))
            .unwrap();
        instance.app.clone().oneshot(request)
    };
    assert_eq!(
        put("ann", picture.get_ref().clone())
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        put("mia", b"<svg/>".to_vec()).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        put("mia", picture.into_inner()).await.unwrap().status(),
        StatusCode::OK
    );
    let url = instance.page().await["logoUrl"]
        .as_str()
        .unwrap()
        .to_owned();
    let get = |etag: Option<String>| {
        let mut request = instance.browser("ann", "GET", &url);
        if let Some(etag) = etag {
            request = request.header(header::IF_NONE_MATCH, etag);
        }
        instance
            .app
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
    };
    let response = get(None).await.unwrap();
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    let etag = response.headers()[header::ETAG]
        .to_str()
        .unwrap()
        .to_owned();
    let logo = image::load_from_memory(&body_bytes(response).await).unwrap();
    assert_eq!(
        (logo.width(), logo.height()),
        (256, 128),
        "it keeps its shape"
    );
    assert_eq!(
        logo.to_rgba8().get_pixel(9, 9).0,
        [200, 30, 60, 128],
        "and stays see-through"
    );
    assert_eq!(
        get(Some(etag)).await.unwrap().status(),
        StatusCode::NOT_MODIFIED
    );
    let (status, _) = instance
        .send("mia", "DELETE", &format!("{OFFICE}/logo"), None)
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(instance.page().await["logoUrl"], Value::Null);
}

/// Runs the setup command as a person does, with their shell and curl, in a
/// folder that has settings already.
#[cfg(unix)]
#[tokio::test]
async fn the_setup_command_joins_a_folders_settings_and_takes_itself_out() {
    use std::os::unix::fs::PermissionsExt;

    let address = format!("127.0.0.1:{}", support::free_port());
    let instance = Instance::at(format!("http://{address}")).await;
    instance.ok("mia", "office.open", office(), None).await;
    let listener = tokio::net::TcpListener::bind(&address).await.unwrap();
    let app = instance.app.clone();
    tokio::spawn(async move { axum::serve(listener, app).await });

    let folder = instance.root.path().join("my app");
    std::fs::create_dir_all(folder.join(".claude")).unwrap();
    let (settings, servers) = (".claude/settings.local.json", ".mcp.json");
    let own_settings = json!({
        "permissions": {"allow": ["Bash(npm test)"]},
        "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "say done"}]}]},
    });
    let own_servers =
        json!({"mcpServers": {"other": {"type": "http", "url": "https://mcp.example"}}});
    let write = |file: &str, text: &str| std::fs::write(folder.join(file), text).unwrap();
    let read = |file: &str| {
        let text = std::fs::read_to_string(folder.join(file)).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()
    };
    write(settings, &own_settings.to_string());
    write(servers, "{ not json");
    // This folder's own tester has only the tools of its list.
    let agents = folder.join(".claude/agents");
    std::fs::create_dir(&agents).unwrap();
    let tester = |tools: &str| {
        let file = format!("---\nname: qa\ntools: {tools}\n---\nYou test.\n");
        std::fs::write(agents.join("qa.md"), file).unwrap();
    };
    tester("Read, Bash");

    // Programs as a computer with Windows has them. Its python3 only offers to
    // install one, `wslpath` tells where Windows finds a folder, and a folder
    // stays as long as a program stands in it or has one of its files open.
    let programs = instance.root.path().join("programs");
    std::fs::create_dir(&programs).unwrap();
    let program = |name: &str, line: &str| {
        let program = programs.join(name);
        std::fs::write(&program, format!("#!/bin/sh\n{line}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    program("python3", "exit 49");
    program("python", r#"PATH=${PATH#*:} exec python3 "$@""#);
    program("wslpath", r"printf '%s\n' 'C:\Users\mia\my app'");
    program(
        "rm",
        r#"case $* in -rf*.claude/office)
          ! ls -l /proc/[0-9]*/cwd /proc/[0-9]*/fd 2>/dev/null |
            grep -qF " -> $(pwd -P)/.claude/office" || exit 1
        esac
        PATH=${PATH#*:} exec rm "$@""#,
    );
    program("sleep", "PATH=${PATH#*:} exec sleep 0.05");
    let path = format!("{}:{}", programs.display(), std::env::var("PATH").unwrap());
    let run = async |command: String, input: &str| {
        let folder = folder.clone();
        let path = path.clone();
        let input = input.to_owned();
        let output = tokio::task::spawn_blocking(move || {
            use std::{io::Write, process::Stdio};
            let mut child = std::process::Command::new("sh")
                .args(["-c", &command])
                .current_dir(&folder)
                .env("CLAUDE_PROJECT_DIR", &folder)
                .env("PATH", &path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            // A command that reads nothing may be gone by now.
            let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
            child.wait_with_output().unwrap()
        });
        let output = output.await.unwrap();
        (
            output.status.code().unwrap(),
            String::from_utf8(output.stdout).unwrap(),
            String::from_utf8(output.stderr).unwrap(),
        )
    };
    let command = async || {
        let (_, setup) = instance
            .send("mia", "POST", &format!("{OFFICE}/connections"), None)
            .await;
        setup["command"].as_str().unwrap().to_owned()
    };

    // Settings it can't read stop it before it uses the command up.
    let first = command().await;
    let (code, _, error) = run(first.clone(), "").await;
    assert!(
        code == 1 && error.contains(".mcp.json is not a JSON file"),
        "{error}"
    );
    write(servers, &own_servers.to_string());
    let (code, words, error) = run(first.clone(), "").await;
    assert!(
        code == 0 && words.starts_with("Connected to the office of Project."),
        "{error}"
    );
    assert!(words.contains("Add mcp__office__create_task"), "{words}");
    assert_eq!(
        read(settings)["permissions"]["allow"],
        json!(["Bash(npm test)", "mcp__office"])
    );
    assert_eq!(read(settings)["hooks"]["Stop"].as_array().unwrap().len(), 2);
    let joined = read(servers)["mcpServers"].clone();
    assert_eq!(joined["other"], own_servers["mcpServers"]["other"]);
    assert_eq!(
        joined["office"]["url"],
        format!("http://{address}/mcp/office")
    );
    let key = read(".claude/office/headers.json")["Authorization"].clone();
    for file in [settings, servers] {
        let text = std::fs::read_to_string(folder.join(file)).unwrap();
        assert!(!text.contains("oloffice_"), "people may share {file}");
    }
    let helper = || {
        let servers = read(servers);
        let helper = &servers["mcpServers"]["office"]["headersHelper"];
        helper.as_str().unwrap().to_owned()
    };
    assert_eq!(
        helper(),
        r"cat .claude/office/headers.json || type .claude\office\headers.json",
        "a shell and Windows' cmd.exe understand it"
    );
    let (code, headers, error) = run(helper(), "").await;
    assert_eq!(code, 0, "{error}");
    assert_eq!(
        serde_json::from_str::<Value>(&headers).unwrap(),
        json!({"Authorization": key})
    );
    let (code, _, error) = run(first, "").await;
    assert!(
        code == 1 && error.contains("expired or was used"),
        "{error}"
    );

    // A folder that connects again stands in the office once, with a new key.
    // Linux keeps this one: cmd.exe can't stand in it and needs its whole path.
    program(
        "wslpath",
        r"printf '%s\n' '\\wsl.localhost\Ubuntu\home\mia\my app'",
    );
    tester("Read, Bash, mcp__office__create_task");
    let (code, words, error) = run(command().await, "").await;
    assert_eq!(code, 0, "{error}");
    assert!(words.ends_with("what you want done.\n"), "{words}");
    std::fs::remove_dir_all(&agents).unwrap();
    assert_eq!(
        helper(),
        r#"cat .claude/office/headers.json || type "\\wsl.localhost\Ubuntu\home\mia\my app\.claude\office\headers.json""#
    );
    assert_ne!(read(".claude/office/headers.json")["Authorization"], key);
    assert_eq!(read(settings)["hooks"]["Stop"].as_array().unwrap().len(), 2);
    let connections = instance.page().await["connections"].clone();
    assert_eq!(connections.as_array().unwrap().len(), 1);
    let name = connections[0]["name"].as_str().unwrap();
    assert!(name.starts_with("my app on "), "{name}");

    // The hooks that it wrote reach the office, and an order wakes the chat.
    let hook = |event: &str| {
        read(settings)["hooks"][event]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["hooks"]
            .clone()
    };
    let told = hook("UserPromptSubmit")[0]["command"]
        .as_str()
        .unwrap()
        .to_owned();
    let prompt =
        json!({"session_id":"s1","hook_event_name":"UserPromptSubmit","prompt":"/office Hello"})
            .to_string();
    let (code, answer, _) = run(told.clone(), &prompt).await;
    let answer: Value = serde_json::from_str(&answer).unwrap();
    let brief = answer["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert!(code == 0 && brief.starts_with("You are Zed"), "{brief}");
    // Most reports go out without a shell, so Claude Code fills in the folder.
    let shown = hook("PreToolUse")[0].clone();
    let arguments = shown["args"].as_array().unwrap().iter().map(|argument| {
        let place = argument.as_str().unwrap();
        format!(
            "'{}'",
            place.replace("${CLAUDE_PROJECT_DIR}", &folder.to_string_lossy())
        )
    });
    let shown = format!(
        "{} {}",
        shown["command"].as_str().unwrap(),
        arguments.collect::<Vec<_>>().join(" ")
    );
    let event = json!({
        "session_id":"s1","hook_event_name":"PreToolUse",
        "tool_name":"Read","tool_input":{"file_path":folder.join("README.md")},
    });
    let (code, answer, error) = run(shown, &event.to_string()).await;
    assert_eq!((code, answer.as_str(), error.as_str()), (0, "", ""));
    let event = json!({"session_id":"s1","hook_event_name":"Stop"}).to_string();
    let (code, answer, _) = run(told.clone(), &event).await;
    assert_eq!((code, answer.as_str()), (0, ""));
    let order = json!({"projectId":"p1","text":"Say \"hi\" & go"});
    instance.ok("mia", "office.order", order, None).await;
    let wait = hook("Stop")[1]["command"].as_str().unwrap().to_owned();
    let (code, _, order) = run(wait.clone(), &event).await;
    assert_eq!(
        (code, order.as_str()),
        (2, "Office order from Mia: Say \"hi\" & go\n")
    );

    // It ends with the Claude Code that reads what it prints. On Windows a
    // script can't see which program started it.
    let start_waiter = |output: std::io::PipeWriter| {
        let mut waiter = std::process::Command::new("sh")
            .args(["-c", &wait])
            .env("CLAUDE_PROJECT_DIR", &folder)
            .stdin(std::process::Stdio::piped())
            .stdout(output)
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut waiter.stdin.take().unwrap(), event.as_bytes()).unwrap();
        waiter
    };
    let (reader, output) = std::io::pipe().unwrap();
    drop(reader);
    let mut waiter = start_waiter(output);
    let ended = async {
        while waiter.try_wait().unwrap().is_none() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let ended = tokio::time::timeout(Duration::from_secs(20), ended).await;
    waiter.kill().unwrap();
    assert!(ended.is_ok(), "a waiter that nobody reads waits for orders");

    // Without its files a chat goes on alone. An exit with 2 would block it.
    let office_files = folder.join(".claude/office");
    std::fs::rename(&office_files, folder.join("elsewhere")).unwrap();
    for command in [&told, &wait] {
        let (code, words, error) = run(command.clone(), &event).await;
        assert_eq!((code, words.as_str(), error.as_str()), (0, "", ""));
    }
    std::fs::rename(folder.join("elsewhere"), &office_files).unwrap();

    // With the office gone from this folder, its scripts say nothing at all.
    let connection = json!({"connectionId":connections[0]["id"]});
    instance
        .ok("mia", "office.disconnect", connection, None)
        .await;
    for command in [told.clone(), wait.clone()] {
        let (code, words, error) = run(command, &event).await;
        assert_eq!((code, words.trim(), error.as_str()), (0, "", ""));
    }
    #[cfg(target_os = "linux")]
    {
        let _open = std::fs::File::open(folder.join(".claude/office/wait.sh")).unwrap();
        let (code, _, error) = run("sh .claude/office/remove.sh".into(), "").await;
        assert!(
            code == 1 && error.contains("then delete .claude/office."),
            "{error}"
        );
    }
    let (code, _, error) = run("sh .claude/office/remove.sh".into(), "").await;
    assert_eq!(code, 0, "{error}");
    assert_eq!((read(settings), read(servers)), (own_settings, own_servers));
    assert!(!folder.join(".claude/office").exists());
    assert!(!folder.join(".claude/skills").exists());

    // A folder without settings needs nothing that can change them.
    for name in ["python", "node"] {
        program(name, "exit 49");
    }
    for file in [settings, servers] {
        std::fs::remove_file(folder.join(file)).unwrap();
    }
    let (code, _, error) = run(command().await, "").await;
    assert_eq!(code, 0, "{error}");
    assert!(read(settings)["hooks"].is_object() && read(servers)["mcpServers"].is_object());

    // On its way out it waits for a chat that waits for orders.
    let (code, _, error) = run(told, &prompt).await;
    assert_eq!(code, 0, "{error}");
    let (_reader, output) = std::io::pipe().unwrap();
    let mut waiter = start_waiter(output);
    let removed = async {
        #[cfg(target_os = "linux")]
        while std::fs::read_link(format!("/proc/{}/cwd", waiter.id())).unwrap() != office_files {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let disconnected = async {
            while folder.join(".claude/office/headers.txt").exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let connection = json!({"connectionId":instance.page().await["connections"][0]["id"]});
            instance
                .ok("mia", "office.disconnect", connection, None)
                .await;
        };
        tokio::join!(run("sh .claude/office/remove.sh".into(), ""), disconnected).0
    };
    let removed = tokio::time::timeout(Duration::from_secs(20), removed).await;
    let (code, words, error) = removed.expect("the key goes first, so the chat gives up");
    assert_eq!(code, 0, "{error}");
    #[cfg(target_os = "linux")]
    assert!(
        words.starts_with("A Claude Code chat still uses the files here."),
        "{words}"
    );
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
    assert_eq!(waiter.wait().unwrap().code(), Some(0));
}
