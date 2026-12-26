//! A project's office: its teams of agents, the Claude Code folders that
//! report to it, what every agent is doing now, and the orders people give.
//!
//! Claude Code tells the office about its work through hooks, which cost the
//! agents no tokens. What an agent does right now lives in memory (`hub`). What
//! stays lives in the database: runs, tasks, comments and messages.

mod act;
mod hooks;
mod hub;
mod keys;
mod kit;
mod live;
mod logo;
mod model;
mod orders;
mod runs;
mod team;
mod tools;
mod view;

pub(crate) use hooks::HookEvent;
pub(crate) use keys::{end_connections, require_agent};
pub(crate) use logo::MAX_LOGO_BYTES;
pub(crate) use orders::Waited;
pub(crate) use team::retire_agents;
pub(crate) use tools::{NewTask, Talk, TaskChange, WhichTask};

pub use hub::Moment;
pub use live::OfficeEvent;
pub use team::OfficeOperation;
pub use view::*;

use std::sync::Arc;

use tokio::sync::watch;

use crate::{Db, blocking::Lane, live_streams::LiveStreams, timezone::TimeZone};

/// Logo pictures decoded at once.
const LOGO_DECODES: usize = 1;

#[derive(Clone)]
pub struct OfficeService {
    db: Db,
    hub: Arc<hub::Hub>,
    /// The address of this server, which the setup script writes into the
    /// connected folder.
    base_url: Arc<str>,
    time_zone: TimeZone,
    decodes: Lane,
    streams: LiveStreams,
    /// Turns true when the server stops, so waiting chats end at once.
    stopping: watch::Receiver<bool>,
}

impl OfficeService {
    pub fn new(
        db: Db,
        base_url: &str,
        time_zone: TimeZone,
        stopping: watch::Receiver<bool>,
    ) -> Self {
        Self {
            db,
            hub: Arc::default(),
            base_url: base_url.trim_end_matches('/').into(),
            time_zone,
            decodes: Lane::new("office logo", LOGO_DECODES),
            streams: LiveStreams::default(),
            stopping,
        }
    }
}
