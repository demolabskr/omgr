//! 백그라운드 작업의 상태, 재시도 간격, 실행 위치와 나눠 보낼 구간.
//!
//! 작업은 도입한 시스템이 실행한다. 여기서는 받은 상태를 받아들일지, 알릴지와 언제 다시 할지만 정한다.
//! 시각과 난수는 부르는 쪽이 준다.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Queued,
    Preparing,
    Running,
    Writing,
    Zipping,
    /// 취소를 청했고 서버가 멈췄다는 답을 기다린다.
    Cancelling,
    Cancelled,
    Done,
    Partial,
    Failed,
    Expired,
}

impl JobState {
    /// 진행한 정도. 상태는 이 순서로만 나아간다. 끝난 상태는 서로 같다.
    const fn rank(self) -> u8 {
        match self {
            Self::Queued => 0,
            Self::Preparing => 1,
            Self::Running => 2,
            Self::Writing => 3,
            Self::Zipping => 4,
            Self::Cancelling => 5,
            Self::Cancelled | Self::Done | Self::Partial | Self::Failed => 6,
            Self::Expired => 7,
        }
    }

    #[must_use]
    pub const fn is_active(self) -> bool {
        self.rank() < 6
    }

    /// 다음 상태로 받아들일 수 있는지. 드문드문 물어보므로 중간 상태는 건너뛸 수 있다.
    #[must_use]
    pub const fn may_become(self, next: Self) -> bool {
        match next {
            // 확인하는 사이에 끝나고 보관 기간까지 지났을 수 있다.
            Self::Expired => !matches!(self, Self::Cancelled | Self::Failed),
            _ if self.is_active() => self.rank() <= next.rank(),
            _ => self as u8 == next as u8,
        }
    }
}

/// 서버가 알린 작업 하나. 화면에만 쓰는 나머지 내용은 부르는 쪽이 갖는다.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobNews {
    pub job_id: String,
    pub state: JobState,
    /// 서버가 같은 작업을 다시 시작할 때마다 커진다.
    #[serde(default)]
    pub attempt: u32,
    /// 결과를 받을 수 있는 마지막 시각. 1970년부터의 밀리초다.
    #[serde(default)]
    pub expires_at: Option<f64>,
}

/// 받아들여 달라진 작업.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobMove {
    pub job_id: String,
    pub state: JobState,
    /// 사용자에게 한 번 알릴 일이다.
    pub notify: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct JobUpdate {
    /// 내용을 새것으로 바꿔도 되는 작업. 늦게 온 답은 들어 있지 않다.
    pub accepted: Vec<String>,
    pub moved: Vec<JobMove>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct JobCounts {
    pub active: usize,
    /// 끝났지만 아직 보지 않은 작업.
    pub unseen: usize,
}

#[derive(Debug)]
struct Known {
    state: JobState,
    attempt: u32,
    expires_at: Option<f64>,
    unseen: bool,
}

/// 화면이 아는 작업의 상태.
#[derive(Debug, Default)]
pub struct JobBoard {
    jobs: BTreeMap<String, Known>,
}

impl JobBoard {
    /// 이 화면이 시작한 작업을 적어 둔다. 상태를 처음 물었을 때 이미 끝났어도 알린다.
    pub fn track(&mut self, job_id: &str) {
        self.jobs.entry(job_id.to_owned()).or_insert(Known {
            state: JobState::Queued,
            attempt: 0,
            expires_at: None,
            unseen: false,
        });
    }

    /// 받은 상태를 견준다. 화면을 열기 전에 끝난 작업은 알리지 않는다.
    pub fn receive(&mut self, news: Vec<JobNews>) -> JobUpdate {
        let mut update = JobUpdate::default();
        for item in news {
            let JobNews {
                job_id,
                state,
                attempt,
                expires_at,
            } = item;
            let Some(known) = self.jobs.get_mut(&job_id) else {
                let known = Known {
                    state,
                    attempt,
                    expires_at,
                    unseen: false,
                };
                self.jobs.insert(job_id.clone(), known);
                update.accepted.push(job_id.clone());
                update.moved.push(JobMove {
                    job_id,
                    state,
                    notify: false,
                });
                continue;
            };
            let again = attempt > known.attempt;
            if attempt < known.attempt || (!again && !known.state.may_become(state)) {
                continue;
            }
            // 끝난 것을 알리지 못한 채 만료했으면 만료를 알린다.
            let ended = matches!(state, JobState::Done | JobState::Partial | JobState::Failed)
                || (state == JobState::Expired && (again || known.state.is_active()));
            let notify = ended && (again || known.state != state);
            let moved = again || known.state != state;
            known.state = state;
            known.attempt = attempt;
            known.expires_at = expires_at;
            // 다시 시작했으면 앞서 끝난 것은 지난 일이다.
            known.unseen = notify || (known.unseen && !state.is_active());
            update.accepted.push(job_id.clone());
            if moved {
                update.moved.push(JobMove {
                    job_id,
                    state,
                    notify,
                });
            }
        }
        update
    }

    /// 보관 기간이 끝난 작업을 만료로 바꾼다. 서버에 다시 묻기 전에 받기를 막는다.
    pub fn expire(&mut self, now: f64) -> Vec<JobMove> {
        let mut moved = Vec::new();
        for (job_id, known) in &mut self.jobs {
            let over = known.expires_at.is_some_and(|at| at <= now);
            if over && matches!(known.state, JobState::Done | JobState::Partial) {
                known.state = JobState::Expired;
                moved.push(JobMove {
                    job_id: job_id.clone(),
                    state: known.state,
                    notify: false,
                });
            }
        }
        moved
    }

    /// 서버의 목록에 없는 작업을 잊는다. 권한을 잃었거나 이력이 지워졌다.
    pub fn keep_only(&mut self, job_ids: &[String]) {
        self.jobs.retain(|job_id, _| job_ids.contains(job_id));
    }

    /// 목록을 봤다.
    pub fn see(&mut self) {
        for known in self.jobs.values_mut() {
            known.unseen = false;
        }
    }

    #[must_use]
    pub fn state(&self, job_id: &str) -> Option<JobState> {
        self.jobs.get(job_id).map(|known| known.state)
    }

    #[must_use]
    pub fn counts(&self) -> JobCounts {
        let count = |test: fn(&Known) -> bool| self.jobs.values().filter(|job| test(job)).count();
        JobCounts {
            active: count(|job| job.state.is_active()),
            unseen: count(|job| job.unseen),
        }
    }
}

/// 처음 다시 하기까지의 시간(ms)과 다음 간격의 배수.
const FIRST_WAIT: f64 = 2_000.0;
const GROWTH: f64 = 3.0;
/// 여러 화면이 한꺼번에 다시 하지 않도록 흩어 주는 폭.
const SPREAD: f64 = 0.2;
/// 서버가 청해도 이보다 오래 기다리지 않는다. 사용자가 직접 다시 하게 한다.
const LONGEST_WAIT: f64 = 300_000.0;

/// 다시 하기까지 기다릴 시간(ms). `failed`는 지금까지 실패한 횟수이고 처음 실패가 1이다.
/// 잠깐의 오류가 아니거나 `limit`번을 다 썼으면 `None`이다. `random`은 0부터 1까지다.
#[must_use]
pub fn retry_wait(
    code: &str,
    failed: u32,
    limit: u32,
    retry_after: Option<f64>,
    random: f64,
) -> Option<f64> {
    if !matches!(code, "NETWORK_ERROR" | "SERVER_BUSY") || failed == 0 || failed > limit {
        return None;
    }
    if let Some(seconds) = retry_after.filter(|seconds| seconds.is_finite() && *seconds >= 0.0) {
        let wait = seconds * 1_000.0;
        return (wait <= LONGEST_WAIT).then_some(wait);
    }
    let spread = 1.0 + (random.clamp(0.0, 1.0) * 2.0 - 1.0) * SPREAD;
    let steps = i32::try_from(failed - 1).unwrap_or(i32::MAX);
    Some((FIRST_WAIT * GROWTH.powi(steps) * spread).min(LONGEST_WAIT))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    /// 화면에서 바로 만든다.
    Direct,
    Worker,
    Server,
    /// 서버의 백그라운드 작업.
    Job,
}

/// 실행 위치를 가르는 행 수. 그 수까지 든다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct PlaceLimits {
    pub direct: u64,
    pub worker: u64,
    pub server: u64,
}

impl Default for PlaceLimits {
    fn default() -> Self {
        Self {
            direct: 1_000,
            worker: 10_000,
            server: 100_000,
        }
    }
}

/// 이 열 수까지는 행 수만 본다.
const USUAL_COLUMNS: u64 = 20;

/// 파일을 만들 곳. `local`은 브라우저가 자료를 모두 가졌는지, `server`는 서버가 만들 수 있는지다.
#[must_use]
pub fn place(rows: u64, columns: u64, local: bool, server: bool, limits: PlaceLimits) -> Place {
    let weight = rows.saturating_mul(columns.max(USUAL_COLUMNS));
    let within = |limit: u64| weight <= limit.saturating_mul(USUAL_COLUMNS);
    if local && within(limits.direct) {
        Place::Direct
    } else if local && (within(limits.worker) || !server) {
        Place::Worker
    } else if within(limits.server) {
        Place::Server
    } else {
        Place::Job
    }
}

/// 한 번에 보낼 구간.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Segment {
    pub index: usize,
    pub count: usize,
    /// 보낼 행의 순번. 끝은 들지 않는다.
    pub from: usize,
    pub to: usize,
}

/// 나눠 보내는 일의 진행. 답을 받은 구간은 다시 보내지 않는다.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Segments {
    total: usize,
    size: usize,
    next: usize,
    failed: u32,
}

impl Segments {
    /// `size`가 0이면 나누지 않는다.
    #[must_use]
    pub fn new(total: usize, size: usize) -> Self {
        Self {
            total,
            size: if size == 0 { total.max(1) } else { size },
            next: 0,
            failed: 0,
        }
    }

    #[must_use]
    pub fn count(&self) -> usize {
        self.total.div_ceil(self.size).max(1)
    }

    /// 지금 보낼 구간. 모두 답을 받았으면 `None`이다. 행이 없어도 지울 행을 알릴 구간이 하나 있다.
    #[must_use]
    pub fn current(&self) -> Option<Segment> {
        let from = self.next.saturating_mul(self.size);
        (self.next < self.count()).then(|| Segment {
            index: self.next,
            count: self.count(),
            from,
            to: from.saturating_add(self.size).min(self.total),
        })
    }

    /// 구간의 답을 받았다. 지금 구간의 답이 아니면 `false`다.
    pub fn answered(&mut self, index: usize) -> bool {
        if index != self.next || self.next >= self.count() {
            return false;
        }
        self.next += 1;
        self.failed = 0;
        true
    }

    /// 지금 구간이 실패했다. 다시 하기까지 기다릴 시간이며 저절로 다시 하지 않으면 `None`이다.
    pub fn failed(
        &mut self,
        code: &str,
        limit: u32,
        retry_after: Option<f64>,
        random: f64,
    ) -> Option<f64> {
        self.failed = self.failed.saturating_add(1);
        retry_wait(code, self.failed, limit, retry_after, random)
    }

    /// 사용자가 이어서 하기를 눌렀다. 같은 구간부터 횟수를 새로 센다.
    pub fn resume(&mut self) {
        self.failed = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [JobState; 11] = [
        JobState::Queued,
        JobState::Preparing,
        JobState::Running,
        JobState::Writing,
        JobState::Zipping,
        JobState::Cancelling,
        JobState::Cancelled,
        JobState::Done,
        JobState::Partial,
        JobState::Failed,
        JobState::Expired,
    ];

    fn news(job_id: &str, state: JobState, attempt: u32) -> JobNews {
        JobNews {
            job_id: job_id.into(),
            state,
            attempt,
            expires_at: None,
        }
    }

    fn told(board: &mut JobBoard, state: JobState, attempt: u32) -> Option<bool> {
        let update = board.receive(vec![news("a", state, attempt)]);
        update.moved.first().map(|moved| moved.notify)
    }

    #[test]
    fn finished_jobs_never_go_back() {
        for state in ALL {
            for next in ALL {
                let expected = if state.is_active() {
                    next.rank() >= state.rank()
                } else {
                    state == next
                        || (next == JobState::Expired
                            && matches!(state, JobState::Done | JobState::Partial))
                };
                assert_eq!(state.may_become(next), expected, "{state:?} → {next:?}");
            }
        }
    }

    #[test]
    fn a_cancel_request_is_not_a_cancellation() {
        let mut board = JobBoard::default();
        told(&mut board, JobState::Running, 0);
        told(&mut board, JobState::Cancelling, 0);
        assert_eq!(told(&mut board, JobState::Running, 0), None);
        assert_eq!(board.state("a"), Some(JobState::Cancelling));
        assert_eq!(board.counts().active, 1);
        // 멈추기 전에 끝났을 수도 있다.
        assert_eq!(told(&mut board, JobState::Done, 0), Some(true));
    }

    #[test]
    fn each_result_is_told_once() {
        let mut board = JobBoard::default();
        // 화면을 열기 전에 끝난 작업이다.
        assert_eq!(told(&mut board, JobState::Failed, 0), Some(false));
        assert_eq!(board.counts().unseen, 0);
        // 다시 시도해 또 실패하면 새 결과다.
        assert_eq!(told(&mut board, JobState::Failed, 1), Some(true));
        assert_eq!(told(&mut board, JobState::Failed, 1), None);
        assert_eq!(told(&mut board, JobState::Running, 0), None);
        assert_eq!(board.counts().unseen, 1);
        board.see();
        assert_eq!(told(&mut board, JobState::Failed, 1), None);
        assert_eq!(board.counts().unseen, 0);
        board.track("b");
        let update = board.receive(vec![news("b", JobState::Done, 0)]);
        assert!(update.moved[0].notify);
    }

    #[test]
    fn results_expire_without_asking() {
        let mut board = JobBoard::default();
        let mut done = news("a", JobState::Done, 0);
        done.expires_at = Some(1_000.0);
        board.receive(vec![done.clone(), news("b", JobState::Done, 0)]);
        assert!(board.expire(999.0).is_empty());
        assert_eq!(board.expire(1_000.0).len(), 1);
        assert_eq!(board.state("a"), Some(JobState::Expired));
        // 만료하기 전의 답이 늦게 와도 되살리지 않는다.
        assert!(board.receive(vec![done]).accepted.is_empty());
        board.keep_only(&["b".into()]);
        assert_eq!(board.state("a"), None);
        // 확인하는 사이에 끝나고 만료까지 됐으면 그 사실을 알린다.
        board.receive(vec![news("c", JobState::Running, 0)]);
        let update = board.receive(vec![news("c", JobState::Expired, 0)]);
        assert!(update.moved[0].notify);
    }

    #[test]
    fn only_passing_errors_are_retried_three_times() {
        let wait = |code, failed| retry_wait(code, failed, 3, None, 0.5);
        assert_eq!(
            [1, 2, 3, 4].map(|failed| wait("NETWORK_ERROR", failed)),
            [Some(2_000.0), Some(6_000.0), Some(18_000.0), None]
        );
        for code in ["ACCESS_DENIED", "VALUE_INVALID", "SERVER_ERROR"] {
            assert_eq!(wait(code, 1), None);
        }
        assert_eq!(
            retry_wait("SERVER_BUSY", 1, 3, Some(9.0), 0.0),
            Some(9_000.0)
        );
        assert_eq!(retry_wait("SERVER_BUSY", 1, 3, Some(9_999.0), 0.0), None);
        assert_eq!(retry_wait("NETWORK_ERROR", 1, 3, None, 0.0), Some(1_600.0));
        assert_eq!(retry_wait("NETWORK_ERROR", 1, 0, None, 0.5), None);
    }

    #[test]
    fn ac363_rows_decide_the_place() {
        let at = |rows, local| place(rows, 10, local, true, PlaceLimits::default());
        assert_eq!(
            [1_000, 1_001, 10_000, 10_001, 100_000, 100_001].map(|rows| at(rows, true)),
            [
                Place::Direct,
                Place::Worker,
                Place::Worker,
                Place::Server,
                Place::Server,
                Place::Job
            ]
        );
        assert_eq!(at(500, false), Place::Server);
        // 열이 두 배면 기준은 반이 된다.
        let wide = |rows| place(rows, 40, true, true, PlaceLimits::default());
        assert_eq!((wide(500), wide(501)), (Place::Direct, Place::Worker));
        // 서버가 만들 수 없으면 브라우저에서 만든다.
        let alone = place(500_000, 10, true, false, PlaceLimits::default());
        assert_eq!(alone, Place::Worker);
        let own = PlaceLimits {
            direct: 10,
            ..PlaceLimits::default()
        };
        assert_eq!(place(11, 1, true, true, own), Place::Worker);
    }

    #[test]
    fn segments_resume_where_they_stopped() {
        let mut work = Segments::new(12, 5);
        assert_eq!(work.count(), 3);
        assert!(work.answered(0));
        assert!(!work.answered(0));
        assert!(work.failed("NETWORK_ERROR", 1, None, 0.5).is_some());
        assert!(work.failed("NETWORK_ERROR", 1, None, 0.5).is_none());
        work.resume();
        assert!(work.failed("NETWORK_ERROR", 1, None, 0.5).is_some());
        let part = work.current().unwrap();
        assert_eq!((part.index, part.from, part.to), (1, 5, 10));
        assert!(work.answered(1));
        assert_eq!(work.current().unwrap().to, 12);
        assert!(work.answered(2));
        assert_eq!(work.current(), None);
        // 지울 행만 있는 전체 교체도 한 번은 보낸다.
        assert_eq!(Segments::new(0, 5).count(), 1);
        assert_eq!(Segments::new(9, 0).current().unwrap().to, 9);
    }
}
