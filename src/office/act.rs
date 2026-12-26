//! What a character does while its agent uses a tool. Only the tool's name and
//! a short word about it are kept, such as a file's name or `cargo test`, and
//! never what a command, a search or a file says.
use serde::Deserialize;
use serde_json::value::RawValue;

use super::model::{Doing, Kind, shorten};

/// The longest word about the work, such as a file name.
const ABOUT_MAX: usize = 40;

/// The parts of a tool's input that say what the work is about. Other tools
/// may use the same names for something else, so a part that is no text counts
/// as missing.
#[derive(Default)]
struct Input {
    file_path: Option<String>,
    notebook_path: Option<String>,
    command: Option<String>,
    url: Option<String>,
}

impl Input {
    fn read(raw: Option<&RawValue>) -> Self {
        #[derive(Deserialize)]
        struct Parts<'a> {
            #[serde(borrow, default)]
            file_path: Option<&'a RawValue>,
            #[serde(borrow, default)]
            notebook_path: Option<&'a RawValue>,
            #[serde(borrow, default)]
            command: Option<&'a RawValue>,
            #[serde(borrow, default)]
            url: Option<&'a RawValue>,
        }
        let text = |part: Option<&RawValue>| serde_json::from_str(part?.get()).ok();
        raw.and_then(|raw| serde_json::from_str::<Parts<'_>>(raw.get()).ok())
            .map(|parts| Self {
                file_path: text(parts.file_path),
                notebook_path: text(parts.notebook_path),
                command: text(parts.command),
                url: text(parts.url),
            })
            .unwrap_or_default()
    }

    fn file(&self) -> String {
        let path = self.file_path.as_deref().or(self.notebook_path.as_deref());
        shorten(base_name(path.unwrap_or_default()), ABOUT_MAX)
    }
}

/// Whether the tool starts another agent. Claude Code named it `Task` before.
pub(super) fn starts_agent(tool: &str) -> bool {
    matches!(tool, "Agent" | "Task")
}

/// What an agent of this kind does while it uses the tool, and what it is
/// about.
pub(super) fn act(tool: &str, input: Option<&RawValue>, kind: &str) -> (Doing, String) {
    let nothing = String::new();
    match tool {
        "Read" | "NotebookRead" => (Doing::Read, Input::read(input).file()),
        "Skill" => (Doing::Read, nothing),
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => {
            let file = Input::read(input).file();
            let doing = if kind == Kind::Design.as_str() && is_design(&file) {
                Doing::Design
            } else {
                Doing::Write
            };
            (doing, file)
        }
        "Glob" | "Grep" | "LS" | "ToolSearch" | "WebSearch" => (Doing::Search, nothing),
        "WebFetch" => (Doing::Browse, host(Input::read(input).url.as_deref())),
        "Bash" | "PowerShell" => command(&Input::read(input).command.unwrap_or_default()),
        "BashOutput" | "Monitor" | "TaskOutput" => (Doing::Wait, "a command".into()),
        "KillShell" | "TaskStop" => (Doing::Run, nothing),
        "TodoWrite" | "TaskCreate" | "TaskUpdate" | "TaskList" | "TaskGet" | "EnterPlanMode" => {
            (Doing::Plan, nothing)
        }
        "AskUserQuestion" => (Doing::Ask, "a question".into()),
        "ExitPlanMode" => (Doing::Ask, "a plan to check".into()),
        "SendMessage" => (Doing::Talk, nothing),
        tool if starts_agent(tool) => (Doing::Talk, nothing),
        tool => match tool.strip_prefix("mcp__") {
            Some(name) => {
                let server = name.split("__").next().unwrap_or_default();
                server_act(server)
            }
            None => (Doing::Think, nothing),
        },
    }
}

/// What the agent waits for when Claude Code asks for a permission.
pub(super) fn permission(tool: &str, input: Option<&RawValue>) -> String {
    let (doing, about) = act(tool, input, "");
    match (doing, about.as_str()) {
        (Doing::Ask, about) => about.to_owned(),
        (Doing::Run | Doing::Test, about) if !about.is_empty() => format!("OK to run {about}"),
        (Doing::Write, about) if !about.is_empty() => format!("OK to change {about}"),
        (Doing::Read, about) if !about.is_empty() => format!("OK to read {about}"),
        (Doing::Browse, about) if !about.is_empty() => format!("OK to open {about}"),
        _ => "a permission".into(),
    }
}

fn server_act(server: &str) -> (Doing, String) {
    let name = server.to_ascii_lowercase();
    if name == "office" {
        return (Doing::Plan, String::new());
    }
    let browser = ["browser", "chrome", "playwright", "puppeteer", "preview"];
    if browser.iter().any(|word| name.contains(word)) {
        return (Doing::Test, "in the browser".into());
    }
    let shown = server.trim_start_matches("claude_ai_").replace('_', " ");
    (Doing::Run, shorten(&shown, ABOUT_MAX))
}

/// The last part of a path, whichever way its slashes go.
fn base_name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default()
}

fn is_design(file: &str) -> bool {
    let end = file.rsplit('.').next().unwrap_or_default();
    ["css", "scss", "less", "svg", "html", "png", "fig", "pen"]
        .iter()
        .any(|known| end.eq_ignore_ascii_case(known))
}

fn host(url: Option<&str>) -> String {
    url.and_then(|url| url::Url::parse(url).ok())
        .and_then(|url| url.host_str().map(|host| shorten(host, ABOUT_MAX)))
        .unwrap_or_default()
}

/// Programs whose first argument names what they do, not what they do it to.
const PROGRAMS_WITH_COMMANDS: [&str; 34] = [
    "alembic",
    "apt",
    "apt-get",
    "brew",
    "bun",
    "bundle",
    "cargo",
    "composer",
    "dart",
    "deno",
    "docker",
    "dotnet",
    "flutter",
    "gh",
    "git",
    "go",
    "gradle",
    "helm",
    "kubectl",
    "make",
    "mvn",
    "npm",
    "pip",
    "pnpm",
    "poetry",
    "prisma",
    "rails",
    "rake",
    "ruff",
    "systemctl",
    "terraform",
    "uv",
    "vercel",
    "yarn",
];

/// Words that only start another program.
const STARTERS: [&str; 14] = [
    "sudo", "env", "time", "timeout", "nohup", "nice", "npx", "bunx", "exec", "command", "xargs",
    "uvx", "pnpx", "doas",
];

/// Words that tell a check of the work from other commands.
const CHECKS: [&str; 24] = [
    "test",
    "tests",
    "pytest",
    "vitest",
    "jest",
    "mocha",
    "playwright",
    "cypress",
    "nextest",
    "rspec",
    "phpunit",
    "tox",
    "lint",
    "eslint",
    "clippy",
    "mypy",
    "pyright",
    "tsc",
    "typecheck",
    "check",
    "analyze",
    "verify",
    "coverage",
    "e2e",
];

/// A shell command as a program and what it does, such as `git push`: never a
/// path, an address or a value.
fn command(line: &str) -> (Doing, String) {
    let Some(words) = main_command(line) else {
        return (Doing::Run, String::new());
    };
    let is_check = |word: &str| {
        word.split([':', '-', '_', '.', '/'])
            .any(|part| CHECKS.contains(&part.to_ascii_lowercase().as_str()))
    };
    let mut about = words[0].clone();
    if let Some(second) = words.get(1) {
        about.push(' ');
        about.push_str(second);
    }
    let doing = if words.iter().any(|word| is_check(word)) {
        Doing::Test
    } else {
        Doing::Run
    };
    (doing, shorten(&about, ABOUT_MAX))
}

/// The program that a command line is mostly about, and its command: the last
/// one that isn't only a step to it, such as `cd` or `echo`.
fn main_command(line: &str) -> Option<Vec<String>> {
    let mut steps = Vec::new();
    for step in line
        .split(['\n', ';', '|', '&'])
        .filter(|step| !step.trim().is_empty())
    {
        if let Some(words) = program(step) {
            steps.push(words);
        }
        // Text after a heredoc's start is not a command.
        if step.contains("<<") {
            break;
        }
    }
    let minor = |words: &Vec<String>| {
        matches!(
            words[0].as_str(),
            "cd" | "echo"
                | "export"
                | "set"
                | "true"
                | "sleep"
                | "source"
                | "."
                | "head"
                | "tail"
                | "grep"
                | "wc"
                | "sort"
                | "cat"
                | "mkdir"
                | "printf"
                | "tee"
        )
    };
    let main = steps.iter().position(|words| !minor(words)).unwrap_or(0);
    (main < steps.len()).then(|| steps.swap_remove(main))
}

fn program(step: &str) -> Option<Vec<String>> {
    let mut words = step
        .split_whitespace()
        // Settings such as `NAME=value` and what a starter takes, such as
        // `timeout 60`.
        .skip_while(|word| {
            word.contains('=')
                || word.starts_with('-')
                || STARTERS.contains(word)
                || word.trim_end_matches(['s', 'm']).parse::<f64>().is_ok()
        });
    let name = plain(base_name(words.next()?.trim_matches(['(', ')', '"', '\''])))?;
    let mut found = vec![name.clone()];
    let mut rest = words.filter(|word| !word.starts_with('-') && !word.starts_with('+'));
    if PROGRAMS_WITH_COMMANDS.contains(&name.as_str()) {
        let second = rest.next().and_then(plain);
        // `npm run build` is about the build.
        match (second.as_deref(), rest.next().and_then(plain)) {
            (Some("run" | "exec"), Some(third)) if name != "docker" => found.push(third),
            (Some(_), _) => found.extend(second),
            (None, _) => {}
        }
    } else if name.starts_with("python") || matches!(name.as_str(), "node" | "sh" | "bash") {
        found.extend(rest.next().map(base_name).and_then(plain));
    }
    Some(found)
}

/// A word that names a program or a command, and nothing longer or stranger.
fn plain(word: &str) -> Option<String> {
    (word.len() <= 32
        && word
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
        && word
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':')))
    .then(|| word.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, value::to_raw_value};

    fn acts(tool: &str, input: serde_json::Value, kind: &str) -> (Doing, String) {
        act(tool, Some(&to_raw_value(&input).unwrap()), kind)
    }

    #[test]
    fn commands_are_a_program_and_what_it_does() {
        for (line, doing, about) in [
            ("cargo test --locked", Doing::Test, "cargo test"),
            (
                "cd /home/me/app && npm run test:unit -- --watch=false",
                Doing::Test,
                "npm test:unit",
            ),
            ("npm run build", Doing::Run, "npm build"),
            (
                "RUST_LOG=debug timeout 60 cargo run --release",
                Doing::Run,
                "cargo run",
            ),
            ("git push -u origin my-branch", Doing::Run, "git push"),
            ("npx tsc --noEmit", Doing::Test, "tsc"),
            ("python3 -m pytest tests/ -q", Doing::Test, "python3 pytest"),
            ("python3 manage.py migrate", Doing::Run, "python3 manage.py"),
            (".venv/bin/pytest -x", Doing::Test, "pytest"),
            ("cat package.json | grep version", Doing::Run, "cat"),
            ("scripts/check.sh", Doing::Test, "check.sh"),
            ("docker run -it postgres", Doing::Run, "docker run"),
            (
                "cat > notes.txt <<'EOF'\nrm -rf /secret\nEOF",
                Doing::Run,
                "cat",
            ),
            ("", Doing::Run, ""),
            ("   \n ", Doing::Run, ""),
        ] {
            assert_eq!(command(line), (doing, about.to_owned()), "{line}");
        }
    }

    #[test]
    fn a_command_never_shows_its_values() {
        for line in [
            "export TOKEN=s3cret-value",
            "TOKEN=s3cret-value ./deploy",
            "mysql -ps3cret-value --user=root",
            "curl -H 'Authorization: Bearer s3cret-value' https://s3cret-value.example",
            "echo s3cret-value",
            "psql postgres://me:s3cret-value@db/app",
            "ssh s3cret-value",
            "git clone https://me:s3cret-value@github.com/a/b",
        ] {
            let (_, about) = command(line);
            assert!(!about.contains("s3cret"), "{line}: {about}");
        }
    }

    #[test]
    fn tools_become_movements_with_a_word_about_them() {
        let read = json!({"file_path":"/home/me/app/src/sign-in.jsx","limit":20});
        assert_eq!(
            acts("Read", read, "frontend"),
            (Doing::Read, "sign-in.jsx".into())
        );
        let styles =
            json!({"file_path":"C:\\work\\app\\theme.css","old_string":"a","new_string":"b"});
        assert_eq!(
            acts("Edit", styles.clone(), "design"),
            (Doing::Design, "theme.css".into())
        );
        assert_eq!(
            acts("Edit", styles, "backend"),
            (Doing::Write, "theme.css".into())
        );
        let page = json!({"url":"https://docs.flutter.dev/ui?secret=1","prompt":"x"});
        assert_eq!(
            acts("WebFetch", page, "mobile"),
            (Doing::Browse, "docs.flutter.dev".into())
        );
        assert_eq!(
            acts("Grep", json!({"pattern":"password"}), ""),
            (Doing::Search, String::new())
        );
        assert_eq!(
            acts("mcp__office__create_task", json!({}), "").0,
            Doing::Plan
        );
        assert_eq!(
            acts("mcp__claude_ai_Google_Drive__search", json!({}), ""),
            (Doing::Run, "Google Drive".into())
        );
        assert_eq!(
            acts("mcp__claude-in-chrome__navigate", json!({}), "").0,
            Doing::Test
        );
        // Another tool's input may hold anything under the same names.
        assert_eq!(
            acts("Read", json!({"file_path":{"a":1}}), ""),
            (Doing::Read, String::new())
        );
        assert_eq!(act("Bash", None, ""), (Doing::Run, String::new()));
        assert_eq!(act("SomethingNew", None, ""), (Doing::Think, String::new()));
    }

    #[test]
    fn a_permission_says_what_it_is_for() {
        let ask = |tool: &str, input| permission(tool, Some(&to_raw_value(&input).unwrap()));
        assert_eq!(
            ask("Bash", json!({"command":"git push"})),
            "OK to run git push"
        );
        assert_eq!(
            ask("Write", json!({"file_path":"/a/b.rs"})),
            "OK to change b.rs"
        );
        assert_eq!(ask("AskUserQuestion", json!({})), "a question");
        assert_eq!(ask("mcp__x__y", json!({})), "OK to run x");
        assert_eq!(permission("Grep", None), "a permission");
    }
}
