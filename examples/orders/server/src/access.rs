//! 요청자 식별과 권한 판정. 실제 인증이 아니며 예제에서만 쓴다.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::error::{ApiResult, Code};
use crate::orders::{Column, Order};

pub type User = &'static str;

const USERS: [User; 5] = ["kim", "lee", "park", "choi", "none"];
/// 전체 공개와 공통 보기를 관리하고 감사 기록을 보는 가상 사용자.
pub const ADMIN: User = "kim";

pub fn user_named(name: &str) -> Option<User> {
    USERS.into_iter().find(|user| *user == name)
}

/// `x-demo-user`가 없거나 모르는 사용자면 `SESSION_EXPIRED`다.
pub fn identify(headers: &HeaderMap) -> ApiResult<User> {
    headers
        .get("x-demo-user")
        .and_then(|value| value.to_str().ok())
        .and_then(user_named)
        .ok_or_else(|| Code::SessionExpired.into())
}

#[derive(Clone, Copy, Debug, Hash, Serialize)]
pub struct Permissions {
    pub read: bool,
    pub detail: bool,
    pub copy: bool,
    pub export: bool,
    pub search: bool,
    pub sort: bool,
    pub filter: bool,
    /// 보기를 개인 범위 밖으로 저장한다.
    pub share: bool,
    /// 가린 값의 원문을 본다.
    pub reveal: bool,
    /// 파일을 가져와 자료를 바꾼다.
    pub import: bool,
    /// 새 주문을 더한다.
    pub create: bool,
    /// 있는 주문의 값을 바꾼다.
    pub edit: bool,
    /// 주문을 지운다.
    pub delete: bool,
    /// 목록을 인쇄한다.
    pub print: bool,
}

impl Permissions {
    fn all(allowed: bool) -> Self {
        Self {
            read: allowed,
            detail: allowed,
            copy: allowed,
            export: allowed,
            search: allowed,
            sort: allowed,
            filter: allowed,
            share: allowed,
            reveal: allowed,
            import: allowed,
            create: allowed,
            edit: allowed,
            delete: allowed,
            print: allowed,
        }
    }
}

/// 행이나 셀에서 거부할 수 있는 동작.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Detail,
    Copy,
    Select,
    Reveal,
    Edit,
    Delete,
    Print,
}

/// 상태가 `status`인 주문에서 거부할 동작.
#[derive(Clone, Debug, Deserialize, Serialize, Hash)]
#[serde(deny_unknown_fields)]
pub struct RowRule {
    status: String,
    #[serde(default)]
    deny: BTreeSet<Action>,
    #[serde(default)]
    cells: BTreeMap<Column, BTreeSet<Action>>,
}

/// 한 사용자의 권한 전부. 조회 결과의 식별자에도 그대로 들어가므로 판정에 쓰는 값은 모두 여기에 둔다.
#[derive(Clone, Debug, Hash)]
pub struct Access {
    pub permissions: Permissions,
    pub hidden: BTreeSet<Column>,
    /// 볼 수는 있지만 원문을 주지 않는 열.
    pub masked: BTreeSet<Column>,
    /// 비어 있으면 행별 판정을 보내지 않는다.
    pub rows: Vec<RowRule>,
}

impl Access {
    pub fn denied() -> Self {
        Self {
            permissions: Permissions::all(false),
            hidden: BTreeSet::from(Column::ALL),
            masked: BTreeSet::new(),
            rows: Vec::new(),
        }
    }

    /// 응답에 싣는 권한. 조회할 수 없으면 나머지도 허용하지 않는다.
    pub fn effective(&self) -> Permissions {
        if self.permissions.read {
            self.permissions
        } else {
            Permissions::all(false)
        }
    }

    /// 볼 수 있는 열. 화면 순서를 따른다.
    pub fn visible(&self) -> Vec<Column> {
        Column::ALL
            .into_iter()
            .filter(|column| self.can_see(*column))
            .collect()
    }

    pub fn can_see(&self, column: Column) -> bool {
        !self.hidden.contains(&column)
    }

    pub fn hidden_keys(&self) -> impl Iterator<Item = &'static str> {
        self.hidden.iter().map(|column| column.key())
    }

    /// 볼 수 있는 열 가운데 가린 열. 숨긴 열의 이름은 알리지 않는다.
    pub fn masked_keys(&self) -> Vec<&'static str> {
        self.masked
            .iter()
            .filter(|column| self.can_see(**column))
            .map(|column| column.key())
            .collect()
    }

    /// 이 사용자가 받을 수 있는 값으로 바꾼 자료. 검색과 정렬도 이 값으로 해서 결과로 원문을 알아낼 수 없다.
    pub fn mask<'a>(&self, orders: &'a [Order]) -> Cow<'a, [Order]> {
        if self.masked.is_empty() {
            return Cow::Borrowed(orders);
        }
        let mut orders = orders.to_vec();
        for order in &mut orders {
            for &column in &self.masked {
                order.mask(column);
            }
        }
        Cow::Owned(orders)
    }

    fn rules_for<'a>(&'a self, order: &'a Order) -> impl Iterator<Item = &'a RowRule> {
        self.rows.iter().filter(|rule| rule.status == order.status)
    }

    pub fn denies_row(&self, order: &Order, action: Action) -> bool {
        self.rules_for(order)
            .any(|rule| rule.deny.contains(&action))
    }

    pub fn denies_cell(&self, order: &Order, column: Column, action: Action) -> bool {
        self.denies_row(order, action)
            || self
                .rules_for(order)
                .filter_map(|rule| rule.cells.get(&column))
                .any(|denied| denied.contains(&action))
    }

    /// 응답에 싣는 행별 판정. 거부할 것이 있는 행만 담고 판정한 까닭은 알리지 않는다.
    pub fn judge<'a>(&self, orders: impl Iterator<Item = &'a Order>) -> Option<Value> {
        if self.rows.is_empty() {
            return None;
        }
        let mut judged = Map::new();
        for order in orders {
            let mut deny: BTreeSet<Action> = BTreeSet::new();
            let mut cells: BTreeMap<&str, BTreeSet<Action>> = BTreeMap::new();
            for rule in self.rules_for(order) {
                deny.extend(&rule.deny);
                for (column, denied) in &rule.cells {
                    if self.can_see(*column) && !denied.is_empty() {
                        cells.entry(column.key()).or_default().extend(denied);
                    }
                }
            }
            if !deny.is_empty() || !cells.is_empty() {
                judged.insert(order.key.clone(), json!({ "deny": deny, "cells": cells }));
            }
        }
        Some(Value::Object(judged))
    }

    /// 고칠 수 있는 열. 숨기거나 가린 열은 고칠 수 없다.
    pub fn can_change(&self, column: Column) -> bool {
        self.can_see(column) && !self.masked.contains(&column)
    }

    /// 이 사용자가 지금 받을 수 있는 모양의 행.
    pub fn row(&self, order: &Order) -> Value {
        let mut order = order.clone();
        for &column in &self.masked {
            order.mask(column);
        }
        order.to_json(&self.visible())
    }

    /// 조회 권한과 편집 권한 가운데 하나라도 있어야 저장을 받는다.
    pub fn require_save(&self) -> ApiResult<()> {
        self.require_read()?;
        let allowed = self.permissions;
        if allowed.create || allowed.edit || allowed.delete {
            Ok(())
        } else {
            Err(Code::AccessDenied.into())
        }
    }

    pub fn require_read(&self) -> ApiResult<()> {
        if self.permissions.read {
            Ok(())
        } else {
            Err(Code::AccessDenied.into())
        }
    }

    pub fn require_detail(&self) -> ApiResult<()> {
        self.require_read()?;
        if self.permissions.detail {
            Ok(())
        } else {
            Err(Code::DetailDenied.into())
        }
    }

    pub fn require_reveal(&self) -> ApiResult<()> {
        self.require_read()?;
        if self.permissions.reveal {
            Ok(())
        } else {
            Err(Code::AccessDenied.into())
        }
    }

    /// 내보내기 권한과 출력 열을 함께 확인한다.
    pub fn require_export(&self, columns: &[Column]) -> ApiResult<()> {
        self.require_read()?;
        if self.permissions.export && columns.iter().all(|column| self.can_see(*column)) {
            Ok(())
        } else {
            Err(Code::ExportDenied.into())
        }
    }

    pub fn require_print(&self) -> ApiResult<()> {
        self.require_read()?;
        if self.permissions.print {
            Ok(())
        } else {
            Err(Code::PrintDenied.into())
        }
    }

    /// 가져오기 권한과 바꿀 열을 함께 확인한다. 업무 키인 주문 코드는 언제나 볼 수 있어야 한다.
    /// 코드를 볼 수 없는 사용자에게 지울 주문이나 겹친 코드를 알리지 않기 위해서다.
    pub fn require_import(&self, columns: impl IntoIterator<Item = Column>) -> ApiResult<()> {
        self.require_read()?;
        let mut columns = columns.into_iter().chain([Column::Code]);
        if self.permissions.import
            && columns.all(|column| self.can_see(column) && !self.masked.contains(&column))
        {
            Ok(())
        } else {
            Err(Code::AccessDenied.into())
        }
    }
}

pub fn initial_access() -> BTreeMap<User, Access> {
    USERS
        .into_iter()
        .map(|user| {
            let read = user != "none";
            let more = read && user != "choi";
            let hidden = if user == "park" {
                BTreeSet::from([Column::Contact])
            } else {
                BTreeSet::new()
            };
            let permissions = Permissions {
                detail: more,
                copy: more,
                export: more,
                // lee는 가져오기 단추가 사라진 화면을 보여 준다.
                import: more && user != "lee",
                // lee는 있는 주문을 고치기만 한다.
                create: more && user != "lee",
                edit: more,
                delete: more && user != "lee",
                print: more,
                ..Permissions::all(read)
            };
            (
                user,
                Access {
                    permissions,
                    hidden,
                    masked: BTreeSet::new(),
                    rows: Vec::new(),
                },
            )
        })
        .collect()
}
