//! How many live streams each person may keep open.
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard},
};

use tokio_util::sync::CancellationToken;

/// Live streams of one kind that a person may keep open, a small share of the
/// server's connections. A browser tab holds one while it is shown.
const STREAMS_PER_PERSON: usize = 16;

/// The open live streams of each person, oldest first, each with the token
/// that closes it.
#[derive(Clone, Default)]
pub(crate) struct LiveStreams(Arc<Mutex<Streams>>);

#[derive(Default)]
struct Streams {
    opened: u64,
    open: HashMap<String, VecDeque<(u64, CancellationToken)>>,
}

/// One person's live stream, counted until it is dropped.
pub(crate) struct LiveStream {
    streams: LiveStreams,
    user_id: String,
    id: u64,
    /// Cancelled when the person has opened too many newer streams.
    pub(crate) replaced: CancellationToken,
}

impl LiveStreams {
    /// Counts a new live stream of `user_id`. Beyond `STREAMS_PER_PERSON`, the
    /// person's oldest stream is told to close; browsers reconnect a stream
    /// that closes.
    pub(crate) fn open(&self, user_id: &str) -> LiveStream {
        let replaced = CancellationToken::new();
        let mut streams = self.lock();
        streams.opened += 1;
        let id = streams.opened;
        let open = streams.open.entry(user_id.to_owned()).or_default();
        open.push_back((id, replaced.clone()));
        while open.len() > STREAMS_PER_PERSON {
            if let Some((_, oldest)) = open.pop_front() {
                oldest.cancel();
            }
        }
        LiveStream {
            streams: self.clone(),
            user_id: user_id.to_owned(),
            id,
            replaced,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Streams> {
        self.0.lock().expect("live stream registry lock")
    }
}

impl Drop for LiveStream {
    fn drop(&mut self) {
        let mut streams = self.streams.lock();
        if let Some(open) = streams.open.get_mut(&self.user_id) {
            open.retain(|(id, _)| *id != self.id);
            if open.is_empty() {
                streams.open.remove(&self.user_id);
            }
        }
    }
}
