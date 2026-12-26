//! The office page's live stream: who does what now, sent again when it
//! changes, and the moments in between.
use std::time::Duration;

use tokio::{
    sync::{broadcast::error::RecvError, mpsc},
    time::{MissedTickBehavior, interval, sleep},
};
use tokio_stream::wrappers::ReceiverStream;

use super::{
    Moment, OfficeService,
    hub::{Effect, Live},
    keys, view,
};
use crate::{
    AppResult,
    access::{self, Need},
    auth::Actor,
    clock::unix_now,
};

/// Changes within this time go out together, so a page gets a few updates a
/// second at most, however many agents work.
const PACE: Duration = Duration::from_millis(250);
/// How often an open stream checks that its person may still read, and drops
/// agents whose chat has gone silent or lost its connection.
const REVALIDATE: Duration = Duration::from_secs(20);
/// Updates waiting for a slow page. They only replace each other, so few are
/// kept.
const QUEUE: usize = 16;

/// What the live stream sends.
#[derive(Clone, Debug)]
pub enum OfficeEvent {
    /// Who does what now, as JSON.
    State(String),
    /// Something to show once.
    Moment(Moment),
}

impl OfficeService {
    /// Opens the live stream of an office. It ends when the person loses
    /// access or opens too many newer streams, the page goes away, or the
    /// server stops.
    pub async fn live(
        &self,
        actor: &Actor,
        project_id: &str,
    ) -> AppResult<ReceiverStream<OfficeEvent>> {
        self.may_watch(actor, project_id).await?;
        let stream = self.streams.open(&actor.user_id);
        let (sender, receiver) = mpsc::channel(QUEUE);
        let service = self.clone();
        let actor = actor.clone();
        let project_id = project_id.to_owned();
        tokio::spawn(async move {
            let mut stopping = service.stopping.clone();
            tokio::select! {
                () = sender.closed() => {}
                _ = stopping.wait_for(|stopping| *stopping) => {}
                () = stream.replaced.cancelled() => {}
                _ = service.pump(&actor, &project_id, &sender) => {}
            }
        });
        Ok(ReceiverStream::new(receiver))
    }

    async fn may_watch(&self, actor: &Actor, project_id: &str) -> AppResult<()> {
        let project_id = project_id.to_owned();
        access::read(&self.db, actor, move |connection, actor| {
            access::require_project(connection, actor, &project_id, Need::Read, false)?;
            view::require_office(connection, &project_id)
        })
        .await
    }

    /// Takes away what chats show whose connection ended elsewhere, such as
    /// with a new password.
    async fn forget_ended(&self, project_id: &str) -> AppResult<()> {
        let now = unix_now()?;
        let chats = self.hub.floor(project_id).chats(now);
        if chats.is_empty() {
            return Ok(());
        }
        let ended = self
            .db
            .run(move |connection| keys::ended(connection, chats))
            .await?;
        let gone = ended.into_iter().map(|chat_id| Effect::Gone { chat_id });
        self.hub.apply(project_id, gone.collect(), now);
        Ok(())
    }

    /// Sends the stream's events. An error ends the stream, and the page
    /// opens a new one.
    async fn pump(
        &self,
        actor: &Actor,
        project_id: &str,
        sender: &mpsc::Sender<OfficeEvent>,
    ) -> Option<()> {
        self.forget_ended(project_id).await.ok()?;
        let floor = self.hub.floor(project_id);
        let mut changes = floor.changes();
        let mut moments = floor.moments();
        let mut sent = floor.live(unix_now().ok()?);
        send_state(sender, &sent).await?;
        let mut revalidate = interval(REVALIDATE);
        revalidate.set_missed_tick_behavior(MissedTickBehavior::Skip);
        revalidate.tick().await;
        loop {
            tokio::select! {
                biased;
                changed = changes.changed() => {
                    changed.ok()?;
                    sleep(PACE).await;
                    changes.borrow_and_update();
                }
                moment = moments.recv() => {
                    let moment = match moment {
                        Ok(moment) => moment,
                        // What was missed may have been news.
                        Err(RecvError::Lagged(_)) => Moment::News,
                        Err(RecvError::Closed) => return None,
                    };
                    sender.send(OfficeEvent::Moment(moment)).await.ok()?;
                    continue;
                }
                _ = revalidate.tick() => {
                    self.may_watch(actor, project_id).await.ok()?;
                    self.forget_ended(project_id).await.ok()?;
                }
            }
            let live = floor.live(unix_now().ok()?);
            if live != sent {
                send_state(sender, &live).await?;
                sent = live;
            }
        }
    }
}

async fn send_state(sender: &mpsc::Sender<OfficeEvent>, live: &Live) -> Option<()> {
    let state = serde_json::to_string(live).ok()?;
    sender.send(OfficeEvent::State(state)).await.ok()
}
