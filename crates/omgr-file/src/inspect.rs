//! 파일의 형식을 내용으로 가린다.

use serde::{Deserialize, Serialize};

use crate::encoding::{self, EncodingGuess};
use crate::error::{ErrorCode, FileError, Limits};
use crate::{csv, json, xlsx};

/// 읽고 쓰는 형식.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Xlsx,
    Csv,
    Json,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Xlsx => "xlsx",
            Self::Csv => "csv",
            Self::Json => "json",
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct SheetInfo {
    pub name: String,
    pub hidden: bool,
}

/// 파일을 열기 전에 알려 줄 내용.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub format: Format,
    /// XLSX의 시트. 다른 형식은 비어 있다.
    pub sheets: Vec<SheetInfo>,
    /// CSV와 JSON의 인코딩. 앞의 것이 더 그럴듯하다.
    pub encodings: Vec<EncodingGuess>,
    /// CSV에서 감지한 구분자.
    pub delimiter: Option<String>,
    pub bytes: usize,
    /// JSON에서 배열이 있는 경로. 문서 자체가 배열이면 빈 글자다.
    #[serde(default)]
    pub paths: Vec<String>,
    /// 한 줄에 값이 하나씩 있는 JSON Lines인지.
    #[serde(default)]
    pub lines: bool,
}

fn unsupported(detail: &str) -> FileError {
    FileError::new(ErrorCode::TypeUnsupported).detail(detail)
}

/// 형식, 시트와 인코딩을 알아본다. 형식은 내용으로 정하고 확장자가 다르면 거절한다.
///
/// 이름에 확장자가 없으면 확장자를 견주지 않는다. 붙여 넣은 글자나 `Blob`에는 이름이 없기 때문이다.
pub fn inspect(name: &str, bytes: &[u8], limits: &Limits) -> Result<Inspection, FileError> {
    let found = look(name, bytes, limits)?;
    match extension(name) {
        Some(extension)
            if extension != found.format.as_str()
                && !(found.format == Format::Json && is_lines(&extension)) =>
        {
            // TSV는 CSV와 내용으로 가릴 수 없다. 지원을 미룬 형식이라고 알린다.
            if extension == "tsv" && found.format == Format::Csv {
                return Err(unsupported("tsv"));
            }
            Err(FileError::new(ErrorCode::TypeMismatch).detail(found.format.as_str()))
        }
        _ => Ok(found),
    }
}

fn extension(name: &str) -> Option<String> {
    let name = name.rsplit(['/', '\\']).next().unwrap_or(name);
    name.rsplit_once('.')
        .map(|(_, extension)| extension.trim().to_ascii_lowercase())
        .filter(|extension| !extension.is_empty())
}

/// 이름과 견주기 전의 결과. 이름은 내용만으로 가릴 수 없을 때만 본다.
fn look(name: &str, bytes: &[u8], limits: &Limits) -> Result<Inspection, FileError> {
    if bytes.len() > limits.bytes {
        return Err(FileError::limit("bytes"));
    }
    if bytes.is_empty() {
        return Err(FileError::new(ErrorCode::Empty));
    }
    let mut found = Inspection {
        format: Format::Xlsx,
        sheets: Vec::new(),
        encodings: Vec::new(),
        delimiter: None,
        bytes: bytes.len(),
        paths: Vec::new(),
        lines: false,
    };
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        return match xlsx::open(bytes, limits, false)? {
            xlsx::Opened::Xlsx(package) => {
                found.sheets = package
                    .sheets
                    .iter()
                    .map(|sheet| SheetInfo {
                        name: sheet.name.clone(),
                        hidden: sheet.hidden,
                    })
                    .collect();
                Ok(found)
            }
            xlsx::Opened::Other(kind) => Err(unsupported(kind)),
        };
    }
    if let Some(kind) = known(bytes) {
        return Err(match kind {
            "encrypted" => FileError::new(ErrorCode::Encrypted),
            kind => unsupported(kind),
        });
    }

    let encodings = encoding::detect(bytes);
    let Some(first) = encodings.first() else {
        // 앞부분이 깨진 XLSX는 형식을 알아볼 수 없으므로 이름을 믿고 손상으로 알린다.
        return Err(if extension(name).as_deref() == Some("xlsx") {
            FileError::damaged()
        } else {
            FileError::new(ErrorCode::TypeUnsupported)
        });
    };
    let (text, _) = encoding::decode(bytes, Some(&first.name))?;
    let start = text.trim_start();
    if start.is_empty() {
        return Err(FileError::new(ErrorCode::Empty));
    }
    if let Some(kind) = markup(start) {
        return Err(unsupported(kind));
    }
    // `[`로 시작하는 CSV도 있으므로 문법까지 맞거나 확장자가 json일 때만 JSON으로 본다. 확장자가 csv면
    // `[1]`처럼 값만 든 배열은 우연히 문법이 맞은 CSV로 본다.
    let extension = extension(name);
    let is_json =
        || json::is_json(&text) && (extension.as_deref() != Some("csv") || json::has_rows(&text));
    let named = extension.as_deref().is_some_and(is_lines);
    if start.starts_with(['[', '{']) && (named || json::is_lines(&text)) {
        found.format = Format::Json;
        found.lines = true;
    } else if start.starts_with(['[', '{']) && (extension.as_deref() == Some("json") || is_json()) {
        found.format = Format::Json;
        found.paths = json::array_paths(&text);
    } else {
        found.format = Format::Csv;
        found.delimiter = Some(csv::detect_delimiter(&text).to_string());
    }
    found.encodings = encodings;
    Ok(found)
}

/// JSON Lines의 확장자.
fn is_lines(extension: &str) -> bool {
    matches!(extension, "jsonl" | "ndjson")
}

/// 앞부분으로 알아볼 수 있는 다른 형식.
fn known(bytes: &[u8]) -> Option<&'static str> {
    const MARKS: [(&[u8], &str); 11] = [
        (b"%PDF", "pdf"),
        (b"\x89PNG", "png"),
        (b"\xFF\xD8\xFF", "jpg"),
        (b"GIF8", "gif"),
        (b"\x1F\x8B", "gzip"),
        (b"7z\xBC\xAF\x27\x1C", "7z"),
        (b"Rar!", "rar"),
        (b"SQLite format 3\0", "sqlite"),
        (b"{\\rtf", "rtf"),
        // BIFF2~4의 XLS는 복합 문서에 담지 않는다.
        (b"\x09\x04\x06\0", "xls"),
        (b"\x09\x08", "xls"),
    ];
    if bytes.starts_with(b"\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1") {
        // 암호를 건 XLSX는 복합 문서에 `EncryptedPackage`라는 이름으로 담긴다. 이름은 UTF-16이다.
        let has = |name: &str| {
            let wide: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            bytes.windows(wide.len()).any(|part| part == wide)
        };
        return Some(if has("EncryptedPackage") {
            "encrypted"
        } else if has("Workbook") || has("Book") {
            "xls"
        } else {
            "ole"
        });
    }
    MARKS
        .iter()
        .find(|(mark, _)| bytes.starts_with(mark))
        .map(|(_, kind)| *kind)
}

fn markup(text: &str) -> Option<&'static str> {
    let starts = |mark: &str| {
        text.get(..mark.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(mark))
    };
    if ["<html", "<!doctype html", "<table"]
        .iter()
        .any(|mark| starts(mark))
    {
        Some("html")
    } else if starts("<?xml") {
        Some("xml")
    } else {
        None
    }
}
