//! The files that connect a project folder's Claude Code to its office. They
//! are plain project files, which every way to start Claude Code reads: the
//! command line, the desktop app and editors.
use serde_json::{Value, json};

const SETUP: &str = include_str!("kit/setup.sh");
const SEND: &str = include_str!("kit/send.sh");
const WAIT: &str = include_str!("kit/wait.sh");
const REMOVE: &str = include_str!("kit/remove.sh");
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
    let at = |path: &str| quoted(&format!("{base_url}/api/office/{path}"));
    let send = SEND.replace("@SEND_URL@", &at("hooks"));
    let wait = WAIT.replace("@WAIT_URL@", &at("wait"));
    // The files come before the values, so text in a value is never taken for
    // a place to fill in.
    let mut script = SETUP.to_owned();
    for (place, file) in [
        ("@SEND@", send.as_str()),
        ("@WAIT@", wait.as_str()),
        ("@REMOVE@", REMOVE),
        ("@JOIN_PY@", JOIN_PY),
        ("@JOIN_JS@", JOIN_JS),
        ("@SKILL@", SKILL),
        ("@SETTINGS@", &pretty(&settings())),
        ("@MCP@", &pretty(&mcp(base_url))),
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

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

/// The office's part of `.claude/settings.local.json`. Claude Code waits for
/// the office only where the answer matters. What an agent is doing goes out
/// in the background, so no tool waits for it.
fn settings() -> Value {
    let hook = |file: &str, more: Value| {
        let mut hook = json!({
            "type": "command",
            "command": format!("exec sh \"$CLAUDE_PROJECT_DIR/.claude/office/{file}\""),
            "timeout": HOOK_SECONDS,
        });
        if let (Some(hook), Value::Object(more)) = (hook.as_object_mut(), more) {
            hook.extend(more);
        }
        hook
    };
    let tell = hook("send.sh", json!({}));
    let show = hook("send.sh", json!({"async": true}));
    let wait = hook(
        "wait.sh",
        json!({"asyncRewake": true, "timeout": WAITER_SECONDS}),
    );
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

/// The office's part of `.mcp.json`. The key stays out of it, because people
/// commit this file.
fn mcp(base_url: &str) -> Value {
    json!({"mcpServers": {"office": {
        "type": "http",
        "url": format!("{base_url}/mcp/office"),
        "headersHelper": "cat \"${CLAUDE_PROJECT_DIR:-.}/.claude/office/headers.json\"",
        "alwaysLoad": true,
    }}})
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
            "@JOIN_PY@",
            "@SETTINGS@",
            "@MCP@",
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
        assert!(script.contains("https://work.example/mcp/office"));
    }
}
