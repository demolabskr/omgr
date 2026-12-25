//! 파일 오류와 자원 한도.

use std::fmt;

use serde::{Deserialize, Serialize};

/// 파일을 읽거나 쓰지 못한 까닭.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum ErrorCode {
    #[serde(rename = "FILE_TYPE_UNSUPPORTED")]
    TypeUnsupported,
    #[serde(rename = "FILE_TYPE_MISMATCH")]
    TypeMismatch,
    #[serde(rename = "FILE_ENCRYPTED")]
    Encrypted,
    #[serde(rename = "FILE_DAMAGED")]
    Damaged,
    #[serde(rename = "FILE_TOO_LARGE")]
    TooLarge,
    #[serde(rename = "FILE_ENCODING_INVALID")]
    EncodingInvalid,
    #[serde(rename = "FILE_JSON_INVALID")]
    JsonInvalid,
    #[serde(rename = "FILE_EMPTY")]
    Empty,
    #[serde(rename = "FILE_QUOTE_NEEDED")]
    QuoteNeeded,
    /// 옵션이 잘못됐다. `detail`에 옵션의 위치를 적는다. omgr의 옵션 오류와 코드가 같다.
    #[serde(rename = "OPTION_INVALID")]
    Option,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TypeUnsupported => "FILE_TYPE_UNSUPPORTED",
            Self::TypeMismatch => "FILE_TYPE_MISMATCH",
            Self::Encrypted => "FILE_ENCRYPTED",
            Self::Damaged => "FILE_DAMAGED",
            Self::TooLarge => "FILE_TOO_LARGE",
            Self::EncodingInvalid => "FILE_ENCODING_INVALID",
            Self::JsonInvalid => "FILE_JSON_INVALID",
            Self::Empty => "FILE_EMPTY",
            Self::QuoteNeeded => "FILE_QUOTE_NEEDED",
            Self::Option => "OPTION_INVALID",
        }
    }
}

/// 파일 안의 위치. 아는 것만 채운다. 행과 열은 1부터, `offset`은 원본 바이트를 0부터 센다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Position {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<usize>,
}

impl Position {
    pub(crate) fn cell(row: u32, column: usize) -> Self {
        Self {
            row: Some(row),
            column: Some(count(column) + 1),
            ..Self::default()
        }
    }

    pub(crate) fn offset(offset: usize) -> Self {
        Self {
            offset: Some(offset),
            ..Self::default()
        }
    }
}

/// 파일 오류. 셀 값은 담지 않는다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileError {
    pub code: ErrorCode,
    /// 알아본 형식이나 잘못된 옵션의 위치.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// 넘은 한도. [`Limits`]의 이름과 같다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<Position>,
}

impl FileError {
    pub(crate) fn new(code: ErrorCode) -> Self {
        Self {
            code,
            detail: None,
            limit: None,
            at: None,
        }
    }

    pub(crate) fn damaged() -> Self {
        Self::new(ErrorCode::Damaged)
    }

    pub(crate) fn limit(name: &str) -> Self {
        Self {
            limit: Some(name.to_owned()),
            ..Self::new(ErrorCode::TooLarge)
        }
    }

    pub(crate) fn option(path: &str) -> Self {
        Self::new(ErrorCode::Option).detail(path)
    }

    pub(crate) fn detail(mut self, detail: &str) -> Self {
        self.detail = Some(detail.to_owned());
        self
    }

    pub(crate) fn at(mut self, at: Position) -> Self {
        self.at = Some(at);
        self
    }
}

impl fmt::Display for FileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code.as_str())?;
        if let Some(detail) = self.detail.as_ref().or(self.limit.as_ref()) {
            write!(f, ": {detail}")?;
        }
        Ok(())
    }
}

impl std::error::Error for FileError {}

/// 신뢰할 수 없는 파일에 거는 한도. 빠진 항목은 기본값이다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Limits {
    /// 파일의 바이트 수.
    pub bytes: usize,
    /// 압축을 푼 바이트 수. 셀에 든 글자를 모두 더한 바이트 수에도 같은 값을 쓴다.
    /// 공유 문자열 하나를 여러 셀이 가리키면 작은 파일도 크게 불어나기 때문이다.
    pub unpacked: u64,
    /// 압축한 크기에 대한 푼 크기의 배수.
    pub ratio: u64,
    pub sheets: usize,
    pub rows: usize,
    pub columns: usize,
    /// 빈칸을 포함해 메모리에 만드는 셀의 수.
    pub cells: usize,
    /// 셀 하나의 글자 수. 엑셀과 같이 UTF-16 단위로 센다.
    pub text: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            bytes: 50 * 1024 * 1024,
            unpacked: 500 * 1024 * 1024,
            ratio: 200,
            sheets: 100,
            rows: 200_000,
            columns: 500,
            cells: 6_000_000,
            text: DEFAULT_TEXT,
        }
    }
}

/// 엑셀의 셀 하나에 들어가는 글자 수.
pub(crate) const DEFAULT_TEXT: usize = 32_767;

/// UTF-16 단위의 길이가 한도를 넘는지. 바이트 수로 먼저 걸러 대부분은 세지 않는다.
pub(crate) fn too_long(text: &str, limit: usize) -> bool {
    text.len() > limit && text.encode_utf16().count() > limit
}

/// 행과 열의 수. 한도가 있어 넘칠 일은 없지만 넘치면 가장 큰 값으로 둔다.
pub(crate) fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}
