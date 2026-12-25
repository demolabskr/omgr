//! 서버가 메모리에 두는 상태. 잠금은 한 번에 하나만 쓰고 잡은 채 `await`하지 않는다.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::hash::{BuildHasher, Hash, RandomState};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::access::{Access, User, initial_access};
use crate::audit::Audit;
use crate::demo::Faults;
use crate::edit::Saves;
use crate::exports::Exports;
use crate::imports::Imports;
use crate::jobs::Jobs;
use crate::live::Live;
use crate::locks::Locks;
use crate::orders::{Order, initial_orders};
use crate::places::Places;
use crate::reveal::Reveals;
use crate::views::Views;

const TEN_MINUTES: Duration = Duration::from_secs(600);
const PROOF_LIFE: Duration = Duration::from_secs(60);

#[derive(Clone)]
pub struct AppState {
    inner: Arc<Mutex<Inner>>,
}

pub struct Inner {
    pub orders: Vec<Order>,
    pub empty: bool,
    /// 자료가 바뀔 때마다 올라간다. 초기화해도 되돌리지 않는다.
    pub version: u64,
    pub access: BTreeMap<User, Access>,
    pub faults: Faults,
    pub exports: Exports,
    pub imports: Imports,
    pub jobs: Jobs,
    pub saves: Saves,
    pub views: Views,
    pub reveals: Reveals,
    pub audit: Audit,
    pub live: Live,
    pub locks: Locks,
    pub places: Places,
    salt: RandomState,
    sequence: u64,
}

impl AppState {
    pub fn new() -> Self {
        Self::with_lifetimes(TEN_MINUTES, TEN_MINUTES)
    }

    /// 확인 정보와 생성한 파일의 유효 시간을 정한다. 만료를 시험할 때 쓴다.
    pub fn with_lifetimes(confirmation: Duration, file: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                orders: initial_orders(),
                empty: false,
                version: 1,
                access: initial_access(),
                faults: Faults::default(),
                exports: Exports::new(confirmation, file),
                imports: Imports::default(),
                jobs: Jobs::default(),
                saves: Saves::default(),
                views: Views::default(),
                reveals: Reveals::new(PROOF_LIFE),
                audit: Audit::default(),
                live: Live::default(),
                locks: Locks::default(),
                places: Places::default(),
                salt: RandomState::new(),
                sequence: 0,
            })),
        }
    }

    /// 추가 인증의 유효 시간을 정한다. 만료를 시험할 때 쓴다.
    pub fn with_proof_lifetime(self, life: Duration) -> Self {
        self.lock().reveals = Reveals::new(life);
        self
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl Inner {
    /// 지금 조회되는 자료의 원문. 응답과 파일에는 `rows_for`를 쓴다.
    pub fn originals(&self) -> &[Order] {
        if self.empty { &[] } else { &self.orders }
    }

    /// 가릴 열을 가린 자료.
    pub fn rows_for(&self, access: &Access) -> Cow<'_, [Order]> {
        access.mask(self.originals())
    }

    pub fn access_of(&self, user: User) -> Access {
        // 사용자 목록은 고정이다. 없으면 아무 권한도 주지 않는다.
        self.access
            .get(user)
            .cloned()
            .unwrap_or_else(Access::denied)
    }

    /// 원문을 담지 않는 식별자. 서버를 다시 띄우면 달라진다.
    pub fn digest(&self, value: impl Hash) -> String {
        format!("{:016x}", self.salt.hash_one(value))
    }

    pub fn next_id(&mut self, prefix: &str) -> (u64, String) {
        self.sequence += 1;
        let id = format!("{prefix}-{}", self.digest((prefix, self.sequence)));
        (self.sequence, id)
    }

    pub fn reset(&mut self) {
        self.orders = initial_orders();
        self.empty = false;
        self.version += 1;
        self.access = initial_access();
        self.faults = Faults::default();
        self.exports.clear();
        self.imports = Imports::default();
        self.jobs = Jobs::default();
        self.saves = Saves::default();
        self.views = Views::default();
        self.reveals.clear();
        self.audit = Audit::default();
        self.locks = Locks::default();
        self.live.down = false;
        let users: Vec<User> = self.access.keys().copied().collect();
        for user in users {
            self.live.access_changed(user);
        }
        self.publish_reset();
    }
}
