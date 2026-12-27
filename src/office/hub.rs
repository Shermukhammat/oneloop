//! What happens in the offices right now, in memory: what every agent does,
//! which chats are busy or wait for an order, and the moments worth a
//! movement, such as a task handed over. After a restart the next event of
//! each chat brings it back.
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard},
};

use serde::Serialize;
use tokio::sync::{Notify, broadcast, watch};

use super::model::Doing;

/// A chat that has been silent this long is taken for gone, such as one whose
/// computer went to sleep, and its agents are shown as free.
const SILENT_SECONDS: i64 = 30 * 60;
/// No step takes longer, because Claude Code stops a command after ten
/// minutes. One that seems to has ended, and that report got lost.
const STEP_SECONDS: i64 = 15 * 60;
/// How late a report may be. Steps are told in the background, so one may come
/// in after the end of its turn, until its sender gives up.
pub(super) const LATE_SECONDS: i64 = 5;
/// A waiting chat asks again about every 50 seconds.
const LISTENING_SECONDS: i64 = 80;
/// Moments kept for a slow page.
const MOMENTS: usize = 64;
/// Calls of the office's own tools whose caller is remembered.
const CALLS: usize = 64;

/// Something to show once: the page plays it and forgets it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Moment {
    /// An agent gets a task from the lead.
    Hand {
        from: String,
        to: String,
        task_id: Option<String>,
    },
    /// An agent says something: an answer or a report, cut to a few words.
    Say { who: String, text: String },
    /// A lead goes to another team's lead and says this there.
    Visit {
        from: String,
        to: String,
        text: String,
    },
    /// The teams, connections or messages changed: the page reads them again.
    News,
}

/// What a write changes in the live office, once it is saved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Effect {
    Act {
        chat_id: String,
        agent_id: String,
        doing: Doing,
        about: String,
        task_id: Option<String>,
    },
    /// Whether a chat works on something. An idle one takes orders.
    Busy {
        chat_id: String,
        busy: bool,
    },
    /// The chat itself takes a step, so it is busy. When its turn has just
    /// ended the report is late, and the effects after this one don't count.
    Step {
        chat_id: String,
    },
    /// The team a chat leads now.
    Leads {
        chat_id: String,
        team_id: Option<String>,
    },
    /// A chat ended.
    Gone {
        chat_id: String,
    },
    /// An agent uses one of the office's own tools, whose request names only
    /// its call.
    Called {
        call_id: String,
        agent_id: String,
    },
    /// An order came in, so waiting chats look for it.
    Call,
    Show(Moment),
    News,
}

#[derive(Default)]
pub(super) struct Hub {
    offices: Mutex<HashMap<String, Arc<Floor>>>,
}

impl Hub {
    pub(super) fn floor(&self, project_id: &str) -> Arc<Floor> {
        let mut offices = lock(&self.offices);
        if let Some(floor) = offices.get(project_id) {
            return floor.clone();
        }
        let floor = Arc::new(Floor::default());
        offices.insert(project_id.to_owned(), floor.clone());
        floor
    }

    pub(super) fn apply(&self, project_id: &str, effects: Vec<Effect>, now: i64) {
        if !effects.is_empty() {
            self.floor(project_id).apply(effects, now);
        }
    }

    /// Forgets the live office of a project that has none any more. Open
    /// pages keep their own hold on it until they close.
    pub(super) fn forget(&self, project_id: &str) {
        lock(&self.offices).remove(project_id);
    }
}

/// One office, live.
pub(super) struct Floor {
    state: Mutex<State>,
    changes: watch::Sender<u64>,
    moments: broadcast::Sender<Moment>,
    /// Wakes the chats that wait for an order.
    pub(super) call: Notify,
}

impl Default for Floor {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            changes: watch::Sender::new(0),
            moments: broadcast::Sender::new(MOMENTS),
            call: Notify::new(),
        }
    }
}

#[derive(Default)]
struct State {
    people: BTreeMap<String, Act>,
    chats: HashMap<String, Chat>,
    calls: VecDeque<(String, String)>,
}

struct Act {
    chat_id: String,
    doing: Doing,
    about: String,
    task_id: Option<String>,
    since: i64,
}

#[derive(Default)]
struct Chat {
    team_id: Option<String>,
    /// Whether it is in the middle of a turn, and when that was last heard.
    busy: bool,
    turn: i64,
    seen: i64,
    waiter: Option<Waiter>,
}

struct Waiter {
    name: String,
    started: u64,
    seen: i64,
}

impl Chat {
    fn is_busy(&self, now: i64) -> bool {
        self.busy && now - self.turn <= STEP_SECONDS
    }

    /// Notes whether it is busy. Returns whether that changed.
    fn turns(&mut self, busy: bool, now: i64) -> bool {
        let changed = self.is_busy(now) != busy;
        self.busy = busy;
        self.turn = now;
        changed
    }

    fn listens(&self, now: i64) -> bool {
        self.waiter
            .as_ref()
            .is_some_and(|waiter| now - waiter.seen <= LISTENING_SECONDS)
    }

    fn is_here(&self, now: i64) -> bool {
        self.listens(now) || now - self.seen <= SILENT_SECONDS
    }
}

/// The live office as the page gets it. Agents it leaves out are free, and
/// teams it leaves out have no chat.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Live {
    pub people: BTreeMap<String, LiveAct>,
    pub teams: BTreeMap<String, LiveTeam>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveAct {
    pub doing: Doing,
    pub about: String,
    pub task_id: Option<String>,
    pub since: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveTeam {
    /// The team's chat works on something now.
    pub busy: bool,
    /// The team's chat waits, so an order reaches it at once.
    pub listening: bool,
}

/// Whether a waiting chat may go on waiting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Turn {
    /// It may take an order now.
    Free,
    /// It works on something, so orders wait.
    Busy,
    /// A newer waiter of the same chat took over.
    Replaced,
}

impl Floor {
    fn apply(&self, effects: Vec<Effect>, now: i64) {
        let mut moments = Vec::new();
        let mut calls = false;
        let changed = {
            let mut state = lock(&self.state);
            let mut changed = false;
            for effect in effects {
                match effect {
                    Effect::Show(moment) => moments.push(moment),
                    Effect::News => moments.push(Moment::News),
                    Effect::Call => calls = true,
                    Effect::Called { call_id, agent_id } => state.called(call_id, agent_id),
                    Effect::Busy { chat_id, busy } => {
                        let turned = state.chat(&chat_id, now).turns(busy, now);
                        changed |= turned;
                        // A chat that just became free may take an order.
                        calls |= turned && !busy;
                    }
                    Effect::Step { chat_id } => {
                        let chat = state.chat(&chat_id, now);
                        if !chat.busy && now - chat.turn <= LATE_SECONDS {
                            break;
                        }
                        changed |= chat.turns(true, now);
                    }
                    Effect::Leads { chat_id, team_id } => {
                        changed |= state.lead(&chat_id, team_id, now);
                    }
                    Effect::Gone { chat_id } => {
                        state.people.retain(|_, act| act.chat_id != chat_id);
                        state.chats.remove(&chat_id);
                        calls = true;
                        changed = true;
                    }
                    Effect::Act {
                        chat_id,
                        agent_id,
                        doing,
                        about,
                        task_id,
                    } => {
                        state.chat(&chat_id, now);
                        changed |= state.act(chat_id, agent_id, doing, about, task_id, now);
                    }
                }
            }
            changed
        };
        if changed {
            self.changes.send_modify(|count| *count += 1);
        }
        for moment in moments {
            let _ = self.moments.send(moment);
        }
        if calls {
            self.call.notify_waiters();
        }
    }

    pub(super) fn live(&self, now: i64) -> Live {
        let state = lock(&self.state);
        let here = |chat_id: &str| {
            state
                .chats
                .get(chat_id)
                .is_some_and(|chat| chat.is_here(now))
        };
        Live {
            people: state
                .people
                .iter()
                .filter(|(_, act)| {
                    let goes_on = match act.doing {
                        Doing::Idle => false,
                        Doing::Wait | Doing::Ask | Doing::Fail => true,
                        _ => now - act.since <= STEP_SECONDS,
                    };
                    goes_on && here(&act.chat_id)
                })
                .map(|(agent_id, act)| {
                    let act = LiveAct {
                        doing: act.doing,
                        about: act.about.clone(),
                        task_id: act.task_id.clone(),
                        since: act.since,
                    };
                    (agent_id.clone(), act)
                })
                .collect(),
            teams: state
                .chats
                .values()
                .filter(|chat| chat.is_here(now))
                .filter_map(|chat| {
                    let team = LiveTeam {
                        busy: chat.is_busy(now),
                        listening: chat.listens(now),
                    };
                    Some((chat.team_id.clone()?, team))
                })
                .collect(),
        }
    }

    /// The chats that show something now.
    pub(super) fn chats(&self, now: i64) -> Vec<String> {
        lock(&self.state)
            .chats
            .iter()
            .filter(|(_, chat)| chat.is_here(now))
            .map(|(chat_id, _)| chat_id.clone())
            .collect()
    }

    pub(super) fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    pub(super) fn moments(&self) -> broadcast::Receiver<Moment> {
        self.moments.subscribe()
    }

    /// A chat's waiter asks for an order. Waiters are named by the second
    /// they started in and their process, and the newest one stays.
    pub(super) fn wait(&self, chat_id: &str, team_id: &str, waiter: &str, now: i64) -> Turn {
        let started = waiter
            .split('.')
            .next()
            .and_then(|second| second.parse().ok())
            .unwrap_or(0);
        let mut state = lock(&self.state);
        let mut changed = state.lead(chat_id, Some(team_id.to_owned()), now);
        let chat = state.chat(chat_id, now);
        changed |= !chat.listens(now);
        let replaced = chat
            .waiter
            .as_ref()
            .is_some_and(|current| current.name != waiter && current.started > started);
        if replaced {
            return Turn::Replaced;
        }
        let taken_over = chat
            .waiter
            .as_ref()
            .is_some_and(|current| current.name != waiter);
        chat.waiter = Some(Waiter {
            name: waiter.to_owned(),
            started,
            seen: now,
        });
        let turn = if chat.is_busy(now) {
            Turn::Busy
        } else {
            Turn::Free
        };
        drop(state);
        if taken_over {
            // The older waiter looks again and learns that it was replaced.
            self.call.notify_waiters();
        }
        if changed {
            self.changes.send_modify(|count| *count += 1);
        }
        turn
    }

    /// Who made a call of one of the office's own tools.
    pub(super) fn caller(&self, call_id: &str) -> Option<String> {
        lock(&self.state)
            .calls
            .iter()
            .rfind(|(id, _)| id == call_id)
            .map(|(_, agent_id)| agent_id.clone())
    }
}

impl State {
    fn called(&mut self, call_id: String, agent_id: String) {
        if self.calls.len() == CALLS {
            self.calls.pop_front();
        }
        self.calls.push_back((call_id, agent_id));
    }

    fn chat(&mut self, chat_id: &str, now: i64) -> &mut Chat {
        if !self.chats.contains_key(chat_id) {
            // The ones that went without a word don't pile up.
            self.chats.retain(|_, chat| chat.is_here(now));
        }
        let chat = self.chats.entry(chat_id.to_owned()).or_default();
        chat.seen = now;
        chat
    }

    /// Makes the chat the only one that leads the team. Returns whether that
    /// is new.
    fn lead(&mut self, chat_id: &str, team_id: Option<String>, now: i64) -> bool {
        if self.chat(chat_id, now).team_id == team_id {
            return false;
        }
        if team_id.is_some() {
            for chat in self.chats.values_mut() {
                if chat.team_id == team_id {
                    chat.team_id = None;
                }
            }
        }
        self.chat(chat_id, now).team_id = team_id;
        true
    }

    fn act(
        &mut self,
        chat_id: String,
        agent_id: String,
        doing: Doing,
        about: String,
        task_id: Option<String>,
        now: i64,
    ) -> bool {
        if let Some(before) = self.people.get(&agent_id)
            && before.doing == doing
            && before.about == about
            && before.task_id == task_id
            && before.chat_id == chat_id
        {
            return false;
        }
        self.people.insert(
            agent_id,
            Act {
                chat_id,
                doing,
                about,
                task_id,
                since: now,
            },
        );
        true
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("office lock")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn act(chat: &str, agent: &str, doing: Doing) -> Effect {
        Effect::Act {
            chat_id: chat.into(),
            agent_id: agent.into(),
            doing,
            about: "a.rs".into(),
            task_id: None,
        }
    }

    #[test]
    fn only_changes_reach_the_page() {
        let floor = Floor::default();
        let changes = floor.changes();
        floor.apply(vec![act("chat", "bek", Doing::Read)], 10);
        floor.apply(vec![act("chat", "bek", Doing::Read)], 11);
        assert_eq!(*changes.borrow(), 1);
        let live = floor.live(12);
        assert_eq!(live.people["bek"].since, 10);
        floor.apply(vec![act("chat", "bek", Doing::Idle)], 13);
        assert_eq!(*changes.borrow(), 2);
        assert!(floor.live(13).people.is_empty());
    }

    #[test]
    fn a_silent_chat_leaves_its_agents_free_unless_it_waits() {
        let floor = Floor::default();
        floor.apply(vec![act("chat", "bek", Doing::Wait)], 0);
        assert_eq!(floor.live(SILENT_SECONDS).people.len(), 1);
        assert!(floor.live(SILENT_SECONDS + 1).people.is_empty());
        floor.wait("chat", "team", "5.1", SILENT_SECONDS);
        assert_eq!(floor.live(SILENT_SECONDS + 60).people.len(), 1);
        floor.apply(
            vec![Effect::Gone {
                chat_id: "chat".into(),
            }],
            SILENT_SECONDS + 61,
        );
        assert_eq!(floor.live(SILENT_SECONDS + 61), Live::default());
    }

    #[test]
    fn a_step_whose_end_was_never_told_is_over_in_time() {
        let floor = Floor::default();
        let busy = Effect::Busy {
            chat_id: "chat".into(),
            busy: true,
        };
        floor.wait("chat", "team", "5.1", 5);
        floor.apply(vec![busy, act("chat", "bek", Doing::Run)], 10);
        for (now, goes_on) in [(10 + STEP_SECONDS, true), (11 + STEP_SECONDS, false)] {
            let turn = floor.wait("chat", "team", "5.1", now);
            assert_eq!(turn == Turn::Busy, goes_on);
            let live = floor.live(now);
            assert_eq!(live.teams["team"].busy, goes_on);
            assert_eq!(live.people.contains_key("bek"), goes_on);
        }
    }

    #[test]
    fn a_step_told_after_the_end_of_its_turn_changes_nothing() {
        let floor = Floor::default();
        let step = || {
            let chat_id = "chat".into();
            vec![Effect::Step { chat_id }, act("chat", "bek", Doing::Run)]
        };
        let turn = |busy| {
            let chat_id = "chat".into();
            vec![Effect::Busy { chat_id, busy }]
        };
        floor.wait("chat", "team", "5.1", 5);
        floor.apply(step(), 10);
        assert!(floor.live(10).teams["team"].busy);
        floor.apply(turn(false), 11);
        floor.apply(vec![act("chat", "bek", Doing::Idle)], 11);
        floor.apply(step(), 11 + LATE_SECONDS);
        let live = floor.live(11 + LATE_SECONDS);
        assert!(!live.teams["team"].busy && live.people.is_empty());
        // The next turn may begin at once, or go on without a word.
        floor.apply(turn(true), 12);
        floor.apply(step(), 12);
        assert!(floor.live(12).teams["team"].busy);
        floor.apply(turn(false), 20);
        floor.apply(step(), 21 + LATE_SECONDS);
        assert_eq!(floor.live(21 + LATE_SECONDS).people.len(), 1);
    }

    #[test]
    fn chats_that_went_without_a_word_do_not_pile_up() {
        let floor = Floor::default();
        for chat in 0..100 {
            let chat_id = format!("chat-{chat}");
            floor.apply(vec![Effect::Step { chat_id }], chat * SILENT_SECONDS);
        }
        assert!(lock(&floor.state).chats.len() <= 2);
    }

    #[test]
    fn the_newest_waiter_and_the_newest_lead_stay() {
        let floor = Floor::default();
        assert_eq!(floor.wait("chat", "team", "100.1", 100), Turn::Free);
        assert_eq!(floor.wait("chat", "team", "200.2", 200), Turn::Free);
        assert_eq!(floor.wait("chat", "team", "100.1", 201), Turn::Replaced);
        assert_eq!(floor.wait("chat", "team", "200.2", 201), Turn::Free);
        floor.apply(
            vec![Effect::Busy {
                chat_id: "chat".into(),
                busy: true,
            }],
            202,
        );
        assert_eq!(floor.wait("chat", "team", "200.2", 203), Turn::Busy);
        assert_eq!(
            floor.live(203).teams["team"],
            LiveTeam {
                busy: true,
                listening: true
            }
        );
        assert!(!floor.live(203 + LISTENING_SECONDS + 1).teams["team"].listening);
        let leads = Effect::Leads {
            chat_id: "new".into(),
            team_id: Some("team".into()),
        };
        floor.apply(vec![leads], 204);
        assert_eq!(floor.live(204).teams["team"], LiveTeam::default());
    }

    #[tokio::test]
    async fn an_order_or_a_free_chat_wakes_the_waiting_ones() {
        let floor = Floor::default();
        for effects in [
            vec![Effect::Call],
            vec![
                Effect::Busy {
                    chat_id: "chat".into(),
                    busy: true,
                },
                Effect::Busy {
                    chat_id: "chat".into(),
                    busy: false,
                },
            ],
            vec![Effect::Gone {
                chat_id: "chat".into(),
            }],
        ] {
            let woken = floor.call.notified();
            tokio::pin!(woken);
            woken.as_mut().enable();
            floor.apply(effects, 1);
            woken.await;
        }
    }

    #[test]
    fn moments_go_to_open_pages_and_calls_are_remembered_for_a_while() {
        let floor = Floor::default();
        let mut moments = floor.moments();
        floor.apply(vec![Effect::News], 1);
        assert_eq!(moments.try_recv().unwrap(), Moment::News);
        for call in 0..=CALLS {
            let called = Effect::Called {
                call_id: format!("call-{call}"),
                agent_id: format!("agent-{call}"),
            };
            floor.apply(vec![called], 100);
        }
        assert_eq!(floor.caller("call-0"), None);
        assert_eq!(floor.caller("call-1").as_deref(), Some("agent-1"));
    }
}
