//! What an office is made of: the agents, their looks and what they can do.
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::{AppError, AppResult, matching::fold};

/// What an agent is doing now. The browser has words, a movement and a screen
/// for each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Doing {
    Idle,
    Write,
    Run,
    Test,
    Read,
    Search,
    Browse,
    Think,
    Plan,
    Design,
    Talk,
    Wait,
    Ask,
    Fail,
}

/// An agent's kind of work. It picks the things on the desk, and it helps to
/// find the right agent for a task.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Lead,
    Design,
    Frontend,
    Backend,
    Mobile,
    Testing,
    Writing,
    Other,
}

impl Kind {
    const ALL: [Self; 8] = [
        Self::Lead,
        Self::Design,
        Self::Frontend,
        Self::Backend,
        Self::Mobile,
        Self::Testing,
        Self::Writing,
        Self::Other,
    ];

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Lead => "lead",
            Self::Design => "design",
            Self::Frontend => "frontend",
            Self::Backend => "backend",
            Self::Mobile => "mobile",
            Self::Testing => "testing",
            Self::Writing => "writing",
            Self::Other => "other",
        }
    }

    pub(super) fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == name)
    }

    /// Words in a task's text, or in the name of a role, that ask for this kind
    /// of work.
    pub(super) const fn words(self) -> &'static [&'static str] {
        match self {
            Self::Lead | Self::Other => &[],
            Self::Design => &[
                "design", "designer", "mockup", "ui", "ux", "logo", "icon", "icons", "layout",
                "style", "styles", "colors", "colours", "figma",
            ],
            Self::Frontend => &[
                "frontend",
                "react",
                "vue",
                "svelte",
                "component",
                "components",
                "page",
                "pages",
                "browser",
                "css",
                "html",
                "jsx",
                "tsx",
                "web",
                "website",
                "form",
            ],
            Self::Backend => &[
                "backend",
                "api",
                "server",
                "database",
                "db",
                "sql",
                "migration",
                "endpoint",
                "endpoints",
                "query",
                "queries",
                "auth",
                "webhook",
            ],
            Self::Mobile => &[
                "mobile", "flutter", "android", "ios", "dart", "apk", "phone", "kotlin", "swift",
            ],
            Self::Testing => &[
                "test",
                "tests",
                "testing",
                "tester",
                "qa",
                "reviewer",
                "verify",
                "regression",
                "e2e",
                "coverage",
            ],
            Self::Writing => &[
                "docs",
                "documentation",
                "readme",
                "article",
                "post",
                "copy",
                "text",
                "translate",
                "translation",
                "write",
                "writer",
                "copywriter",
            ],
        }
    }
}

/// The Claude model an agent works with. Without one it uses the chat's.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Model {
    Fable,
    Opus,
    Sonnet,
    Haiku,
}

impl Model {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Fable => "fable",
            Self::Opus => "opus",
            Self::Sonnet => "sonnet",
            Self::Haiku => "haiku",
        }
    }
}

/// A color as the browser writes it, such as `#4f7fc4`.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(crate) struct Color(String);

impl Color {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for Color {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let digits = value.strip_prefix('#').unwrap_or_default();
        if digits.len() == 6 && digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
            Ok(Self(value.to_ascii_lowercase()))
        } else {
            Err("is not a color such as #4f7fc4")
        }
    }
}

impl From<Color> for String {
    fn from(color: Color) -> Self {
        color.0
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Hair {
    Short,
    Side,
    Crop,
    Curly,
    Bob,
    Long,
    Bun,
    Pony,
    Scarf,
    Doppi,
    None,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Top {
    Tee,
    Hoodie,
    Shirt,
    Blazer,
}

/// How an agent's character looks. The browser has a default for each part.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub(crate) struct Look {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skin: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hair: Option<Hair>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hair_color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<Top>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trim_color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub legs_color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shoe_color: Option<Color>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gear_color: Option<Color>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub beard: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub glasses: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub headphones: bool,
}

/// An agent, as the office's own rules read it.
#[derive(Clone, Debug)]
pub(super) struct Agent {
    pub id: String,
    pub project_id: String,
    pub team_id: String,
    pub seat: i64,
    pub handle: String,
    pub name: String,
    pub role: String,
    pub kind: String,
    pub brief: String,
    pub model: Option<String>,
}

impl Agent {
    /// The columns `from_row` reads, of `office_agents a JOIN users u`.
    pub(super) const COLUMNS: &str = "a.user_id,a.project_id,a.team_id,a.seat,a.handle,u.display_name,a.role,a.kind,a.brief,a.model";

    pub(super) fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            project_id: row.get(1)?,
            team_id: row.get(2)?,
            seat: row.get(3)?,
            handle: row.get(4)?,
            name: row.get(5)?,
            role: row.get(6)?,
            kind: row.get(7)?,
            brief: row.get(8)?,
            model: row.get(9)?,
        })
    }

    pub(super) fn is_lead(&self) -> bool {
        self.seat == 0
    }

    /// Whether a word an agent wrote is this one's name or handle.
    pub(super) fn is_called(&self, name: &str) -> bool {
        let name = fold(name.trim().trim_start_matches('@'));
        name == fold(&self.name) || name == self.handle
    }

    pub(super) fn find(connection: &Connection, id: &str) -> AppResult<Self> {
        connection
            .prepare_cached(&format!(
                "SELECT {} FROM office_agents a JOIN users u ON u.id=a.user_id WHERE a.user_id=?1",
                Self::COLUMNS
            ))?
            .query_row([id], Self::from_row)
            .optional()?
            .ok_or(AppError::NotFound { resource: "agent" })
    }

    /// The agents of an office, team by team in their order, leads first.
    pub(super) fn all(connection: &Connection, project_id: &str) -> AppResult<Vec<Self>> {
        Ok(connection
            .prepare_cached(&format!(
                "SELECT {} FROM office_agents a JOIN users u ON u.id=a.user_id
                 JOIN office_teams t ON t.id=a.team_id
                 WHERE a.project_id=?1 ORDER BY t.position,a.seat",
                Self::COLUMNS
            ))?
            .query_map([project_id], Self::from_row)?
            .collect::<Result<_, _>>()?)
    }

    /// The lead of a team, or without a team the project manager, who leads
    /// the first one.
    pub(super) fn lead(
        connection: &Connection,
        project_id: &str,
        team_id: Option<&str>,
    ) -> AppResult<Self> {
        connection
            .prepare_cached(&format!(
                "SELECT {} FROM office_agents a JOIN users u ON u.id=a.user_id
                 JOIN office_teams t ON t.id=a.team_id
                 WHERE a.project_id=?1 AND a.seat=0 AND (?2 IS NULL OR a.team_id=?2)
                 ORDER BY t.position LIMIT 1",
                Self::COLUMNS
            ))?
            .query_row(params![project_id, team_id], Self::from_row)
            .optional()?
            .ok_or(AppError::NotFound { resource: "office" })
    }
}

/// The most characters a speech bubble has.
const ALOUD_MAX: usize = 140;

/// At most `max` characters of `text`, with an ellipsis for the rest.
pub(super) fn shorten(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut short: String = text.chars().take(max.saturating_sub(1)).collect();
    short.truncate(short.trim_end().len());
    short.push('…');
    short
}

/// At most `max` UTF-16 units of `text`, the unit every text limit counts,
/// without characters that saved text refuses.
pub(super) fn clean(text: &str, max: usize) -> String {
    let allowed = |character: &char| match character {
        '\n' | '\t' => true,
        '\u{061c}'
        | '\u{200e}'
        | '\u{200f}'
        | '\u{202a}'..='\u{202e}'
        | '\u{2066}'..='\u{2069}' => false,
        character => !character.is_control(),
    };
    let text: String = text.chars().filter(allowed).collect();
    let text = text.trim();
    if text.encode_utf16().count() <= max {
        return text.to_owned();
    }
    let mut units = 1;
    let mut short: String = text
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= max
        })
        .collect();
    short.truncate(short.trim_end().len());
    short.push('…');
    short
}

/// `clean` on one line.
pub(super) fn clean_line(text: &str, max: usize) -> String {
    clean(&text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// The start of a longer text, as somebody says it in the 3D office.
pub(super) fn aloud(words: &str) -> String {
    shorten(&clean_line(words, 1_000), ALOUD_MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_text_is_cut_to_the_limit_with_an_ellipsis() {
        assert_eq!(shorten("  short ", 5), "short");
        assert_eq!(shorten("a longer line", 9), "a longer…");
        assert_eq!(clean("one\u{202e} two\u{7}\nthree", 100), "one two\nthree");
        // An emoji counts as two units.
        assert_eq!(clean("👍👍👍", 5), "👍👍…");
        assert_eq!(clean("👍👍👍", 6), "👍👍👍");
        assert_eq!(clean_line(" a\n  b\tc ", 10), "a b c");
        crate::text::exact(&clean("x\r\u{85}\u{2066}y", 10), "body", 10).unwrap();
    }

    #[test]
    fn the_name_of_an_agent_file_tells_its_kind_of_work() {
        for (kind, names) in [
            (Kind::Design, ["designer", "ui-designer", "ux-expert"]),
            (
                Kind::Frontend,
                ["frontend", "react-expert", "web-developer"],
            ),
            (
                Kind::Backend,
                ["backend", "api-developer", "database-admin"],
            ),
            (Kind::Mobile, ["mobile", "flutter-expert", "ios-developer"]),
            (Kind::Testing, ["qa", "test-runner", "code-reviewer"]),
            (Kind::Writing, ["copywriter", "docs-writer", "translation"]),
        ] {
            for name in names {
                let asked: Vec<Kind> = Kind::ALL
                    .into_iter()
                    .filter(|kind| name.split('-').any(|word| kind.words().contains(&word)))
                    .collect();
                assert_eq!(asked, [kind], "{name}");
            }
        }
    }

    #[test]
    fn colors_are_six_hex_digits() {
        assert_eq!(
            Color::try_from("#4F7Fc4".to_owned()).unwrap().as_str(),
            "#4f7fc4"
        );
        for wrong in ["4f7fc4", "#4f7f", "#4f7fcg", "red", "", "#"] {
            assert!(Color::try_from(wrong.to_owned()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_look_keeps_only_what_was_chosen() {
        let look: Look =
            serde_json::from_str(r##"{"hair":"doppi","topColor":"#3F9E78","glasses":true}"##)
                .unwrap();
        assert_eq!(
            serde_json::to_string(&look).unwrap(),
            r##"{"hair":"doppi","topColor":"#3f9e78","glasses":true}"##
        );
        assert!(serde_json::from_str::<Look>(r#"{"hat":"tall"}"#).is_err());
    }
}
