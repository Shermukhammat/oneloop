//! The files that connect a project folder's Claude Code to its office. They
//! are plain project files, which every way to start Claude Code reads: the
//! command line, the desktop app and editors.
use serde_json::{Value, json};

const SETUP: &str = include_str!("kit/setup.sh");
const SEND: &str = include_str!("kit/send.sh");
const WAIT: &str = include_str!("kit/wait.sh");
const REMOVE: &str = include_str!("kit/remove.sh");
const JOIN_SH: &str = include_str!("kit/join.sh");
const JOIN_PY: &str = include_str!("kit/join.py");
const JOIN_JS: &str = include_str!("kit/join.js");
const SKILL: &str = include_str!("kit/SKILL.md");

/// Seconds that Claude Code waits for the office. It answers in milliseconds,
/// and an office that is down must not hold anyone up.
const HOOK_SECONDS: u32 = 5;
/// The tools whose calls the office answers, or must know before they run.
const ANSWERED_TOOLS: &str = "(Agent|Task|mcp__office__.*)$";
/// The waiter ends by itself long before, with its chat.
const WAITER_SECONDS: u32 = 24 * 60 * 60;

/// The script that sets a folder up. It gets the folder's key with `code` once
/// everything else is in order.
pub(super) fn script(base_url: &str, code: &str, project: &str) -> String {
    let at = |path: &str| format!("{base_url}/api/office/{path}");
    let settings = serde_json::to_string_pretty(&settings(&at("hooks"))).unwrap_or_default();
    let send = SEND.replace("@SEND_URL@", &quoted(&at("hooks")));
    let wait = WAIT.replace("@WAIT_URL@", &quoted(&at("wait")));
    // The files come before the values, so text in a value is never taken for
    // a place to fill in.
    let mut script = SETUP.to_owned();
    for (place, file) in [
        ("@SEND@", send.as_str()),
        ("@WAIT@", wait.as_str()),
        ("@REMOVE@", REMOVE),
        ("@JOIN_SH@", JOIN_SH),
        ("@JOIN_PY@", JOIN_PY),
        ("@JOIN_JS@", JOIN_JS),
        ("@SKILL@", SKILL),
        ("@SETTINGS@", &settings),
    ] {
        script = script.replacen(place, file.trim_end(), 1);
    }
    script
        .replacen("@BASE@", &quoted(base_url), 1)
        .replacen("@CODE@", &quoted(code), 1)
        .replacen("@PROJECT@", &quoted(project), 1)
}

/// What someone gets who runs a setup command too late or twice.
pub(super) const EXPIRED: &str = "\
echo 'This command has expired or was used. Copy a new one from the office page.' >&2
exit 1
";

/// The office's part of `.claude/settings.local.json`. Claude Code waits for
/// the office only where the answer matters.
fn settings(url: &str) -> Value {
    // The shell that Claude Code starts reads the script itself, because each
    // further program costs time on Windows. A script that is gone must not end
    // with 2, which would block the chat.
    let script = |file: &str, seconds: u32| {
        json!({
            "type": "command",
            "command": format!(
                "f=$CLAUDE_PROJECT_DIR/.claude/office/{file}; [ ! -f \"$f\" ] || . \"$f\""
            ),
            "timeout": seconds,
        })
    };
    let tell = script("send.sh", HOOK_SECONDS);
    let mut wait = script("wait.sh", WAITER_SECONDS);
    wait["asyncRewake"] = json!(true);
    // What an agent is doing goes out in the background, so no tool waits for
    // it, and without a shell, because there are many of these.
    let show = json!({
        "type": "command",
        "command": "curl",
        "args": [
            "-sf", "-m", "4",
            "-H", "@${CLAUDE_PROJECT_DIR}/.claude/office/headers.txt",
            "-H", "Content-Type: application/json",
            "--data-binary", "@-", url,
        ],
        "async": true,
    });
    let told = json!([{"hooks": [tell]}]);
    let told_after = |matcher: &str| json!([{"matcher": matcher, "hooks": [tell]}]);
    let shown = json!([{"hooks": [show]}]);
    json!({
        "permissions": {"allow": ["mcp__office"]},
        "enabledMcpjsonServers": ["office"],
        "hooks": {
            "SessionStart": told_after("compact"),
            "UserPromptSubmit": told,
            "PreToolUse": [
                {"matcher": format!("^{ANSWERED_TOOLS}"), "hooks": [tell]},
                {"matcher": format!("^(?!{ANSWERED_TOOLS})"), "hooks": [show]},
            ],
            "PostToolUse": told_after("Agent|Task"),
            "PostToolUseFailure": shown,
            "PermissionRequest": shown,
            "SubagentStop": told,
            "Stop": [{"hooks": [tell, wait]}],
            "StopFailure": told,
            "Interrupt": told,
            "SessionEnd": told,
        },
    })
}

/// A value as one word of a shell script, whatever it holds.
fn quoted(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_is_whole_and_holds_values_safely() {
        let script = script(
            "https://work.example",
            "code-1",
            "It's @SKILL@ $(reboot) `x`",
        );
        for place in [
            "@SEND@",
            "@WAIT@",
            "@REMOVE@",
            "@JOIN_SH@",
            "@JOIN_PY@",
            "@JOIN_JS@",
            "@SETTINGS@",
            "@BASE@",
            "@CODE@",
            "@SEND_URL@",
            "@WAIT_URL@",
        ] {
            assert!(!script.contains(place), "{place} is not filled in");
        }
        assert!(script.contains(r"'It'\''s @SKILL@ $(reboot) `x`'"));
        assert!(script.contains("https://work.example/api/office/wait"));
        assert!(script.contains("https://work.example/api/office/hooks"));
    }
}
