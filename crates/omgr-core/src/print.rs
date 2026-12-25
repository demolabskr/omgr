//! 인쇄할 대상. 내보내기와 같은 범위를 쓰지만 단계가 없어 지금 상태에서 바로 정한다.

use serde::{Deserialize, Serialize};

use crate::export::{ExportQuery, Scope};
use crate::{Error, ErrorCode, Grid, RowKey, Status};

#[derive(Debug, Clone, Deserialize)]
pub struct PrintChoice {
    pub scope: Scope,
    /// 고른 셀 범위에 든 행. `Cells`에만 쓴다.
    #[serde(default)]
    pub keys: Vec<RowKey>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintRequest {
    pub scope: Scope,
    pub query: ExportQuery,
    pub keys: Option<Vec<RowKey>>,
    /// 검색 결과를 모두 골랐을 때 제외한 행. `keys`와 함께 있지 않다.
    pub excluded_keys: Option<Vec<RowKey>>,
    pub result_id: Option<String>,
    /// 인쇄할 행의 수. 조건을 뺀 전체는 물어보기 전에는 모른다.
    pub count: Option<u64>,
}

impl Grid {
    /// 지금 화면의 상태로 인쇄할 대상을 정한다. 상태는 바뀌지 않는다.
    pub fn print_request(&self, choice: PrintChoice) -> Result<PrintRequest, Error> {
        self.ensure_printable()?;
        let PrintChoice { scope, keys } = choice;
        // 이어서 보는 목록에는 지금 쪽이 없다.
        if scope == Scope::Page && self.config.blocks {
            return Err(ErrorCode::PrintScopeChanged.into());
        }
        let count = match scope {
            Scope::Cells => Some(keys.len() as u64),
            _ => self.expected_count(scope),
        };
        if count == Some(0) {
            return Err(ErrorCode::PrintNoRows.into());
        }
        let (keys, excluded_keys) = match scope {
            Scope::All | Scope::Everything => (None, None),
            Scope::Page => (Some(self.page_keys.clone()), None),
            Scope::Selected => self.selection.targets(),
            Scope::Cells => (Some(keys), None),
        };
        Ok(PrintRequest {
            scope,
            query: if scope == Scope::Everything {
                self.everything_query()
            } else {
                self.export_query()
            },
            keys,
            excluded_keys,
            result_id: self.result_id.clone(),
            count,
        })
    }

    fn ensure_printable(&self) -> Result<(), Error> {
        let code = if self.status == Status::Denied {
            ErrorCode::AccessDenied
        } else if !self.permissions().print {
            ErrorCode::PrintDenied
        } else {
            match self.status {
                Status::Ready if self.selection.is_verified() => return Ok(()),
                Status::Empty | Status::NoMatch => ErrorCode::PrintNoRows,
                Status::InvalidKeys => ErrorCode::RowKeyInvalid,
                _ => ErrorCode::PrintScopeChanged,
            }
        };
        Err(code.into())
    }
}
