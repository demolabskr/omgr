//! 파일명 템플릿.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::inspect::Format;
use crate::stamp::Stamp;

/// 템플릿에 넣을 값. 없는 변수는 이름에서 빠진다.
///
/// 사용자와 조직 이름은 넣어도 되는 때만 부르는 쪽이 채운다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NameValues {
    pub format: Format,
    /// 사용자의 시간대로 적은 지금 시각. `2027-01-01T15:30:00`. 날짜 변수를 모두 여기서 만든다.
    pub now: Option<String>,
    pub grid_name: Option<String>,
    pub title: Option<String>,
    pub user_name: Option<String>,
    pub group_name: Option<String>,
    /// 1부터 센 분할 번호. 세 자리부터 쓴다.
    pub part_number: Option<u32>,
    /// 형식의 이름과 다른 확장자. JSON Lines의 `jsonl`이다.
    pub extension: Option<String>,
    /// 같은 작업에서 이미 쓴 이름. 겹치면 `이름 (2)`가 된다.
    pub taken: Vec<String>,
    /// 앱이 정한 변수. 엔진의 변수와 이름이 같으면 엔진의 것을 쓴다.
    #[serde(flatten)]
    pub custom: BTreeMap<String, serde_json::Value>,
}

/// 확장자를 뺀 이름의 최대 글자 수.
const MAX_NAME: usize = 120;
/// 이름의 최대 바이트 수. 255바이트까지 받는 파일 시스템에서 번호와 확장자를 붙일 자리를 남긴다.
const MAX_BYTES: usize = 230;
/// 변수가 비어 남은 자리. 이름에 쓸 수 없는 글자라 값과 섞이지 않는다.
const GAP: char = '\0';

/// 템플릿의 변수를 바꾸고 확장자를 붙인다.
pub fn file_name(template: &str, values: &NameValues) -> String {
    let mut name = String::new();
    let mut rest = template;
    while let Some((before, after)) = rest.split_once('{') {
        name.extend(before.chars().map(safe));
        let Some((variable, next)) = after.split_once('}') else {
            // 닫지 않은 괄호는 글자로 둔다.
            name.push('{');
            rest = after;
            continue;
        };
        let value = values.get(variable).unwrap_or_default();
        let value = value.trim();
        if value.is_empty() {
            name.push(GAP);
        } else {
            // 값에 든 `{title}`은 다시 바꾸지 않는다.
            name.extend(value.chars().map(safe));
        }
        rest = next;
    }
    name.extend(rest.chars().map(safe));

    let mut name = shorten(&tidy(&name), MAX_NAME);
    if name.is_empty() {
        name = "omgr".to_owned();
    }
    // 윈도우는 확장자가 붙어도 이 이름을 장치로 본다.
    let stem = name.split('.').next().unwrap_or("").trim_end();
    let device = ["con", "prn", "aux", "nul"]
        .iter()
        .any(|word| stem.eq_ignore_ascii_case(word))
        || stem.len() == 4
            && stem.get(..3).is_some_and(|head| {
                head.eq_ignore_ascii_case("com") || head.eq_ignore_ascii_case("lpt")
            })
            && stem.ends_with(|c: char| c.is_ascii_digit());
    if device {
        name = shorten(&format!("_{name}"), MAX_NAME);
    }
    let extension = values
        .extension
        .as_deref()
        .filter(|own| {
            (1..=10).contains(&own.len()) && own.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .unwrap_or(values.format.as_str());
    let taken = |name: &str| {
        let name = name.to_lowercase();
        values
            .taken
            .iter()
            .any(|other| other.to_lowercase() == name)
    };
    let mut full = format!("{name}.{extension}");
    let mut number = 2;
    while taken(&full) {
        let suffix = format!(" ({number})");
        full = format!(
            "{}{suffix}.{extension}",
            shorten(&name, MAX_NAME - suffix.len())
        );
        number += 1;
    }
    full
}

impl NameValues {
    fn get(&self, variable: &str) -> Option<String> {
        let now = || {
            let stamp = Stamp::parse(self.now.as_deref()?, None).ok()?;
            Some((stamp.ymd(), stamp.hms()))
        };
        match variable {
            "gridName" => self.grid_name.clone(),
            "title" => self.title.clone(),
            "userName" => self.user_name.clone(),
            "groupName" => self.group_name.clone(),
            "partNumber" => self.part_number.map(|number| format!("{number:03}")),
            "date" => now().map(|((year, month, day), _)| format!("{year:04}{month:02}{day:02}")),
            "time" => now()
                .map(|(_, (hour, minute, second, _))| format!("{hour:02}{minute:02}{second:02}")),
            "datetime" => now().map(|((year, month, day), (hour, minute, second, _))| {
                format!("{year:04}{month:02}{day:02}_{hour:02}{minute:02}{second:02}")
            }),
            "year" => now().map(|((year, ..), _)| format!("{year:04}")),
            "month" => now().map(|((_, month, _), _)| format!("{month:02}")),
            "day" => now().map(|((.., day), _)| format!("{day:02}")),
            _ => match self.custom.get(variable)? {
                serde_json::Value::String(text) => Some(text.clone()),
                serde_json::Value::Number(number) => Some(number.to_string()),
                serde_json::Value::Bool(value) => Some(value.to_string()),
                _ => None,
            },
        }
    }
}

/// 운영체제가 받지 않는 글자를 바꾼다.
fn safe(letter: char) -> char {
    match letter {
        '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
        // 글자의 방향을 뒤집어 확장자를 속이는 글자와 보이지 않는 글자
        '\u{200B}'..='\u{200F}'
        | '\u{202A}'..='\u{202E}'
        | '\u{2060}'..='\u{2069}'
        | '\u{FEFF}' => '_',
        letter if letter.is_control() => '_',
        letter => letter,
    }
}

/// 빈 변수의 둘레에 남은 구분자와 괄호를 정리한다. 이어진 구분자는 처음 하나만 남기고 양 끝이면 모두 뺀다.
fn tidy(name: &str) -> String {
    let mut name = name.to_owned();
    for brackets in ["(\0)", "[\0]"] {
        name = name.replace(brackets, "\0");
    }
    let joint = |letter: char| matches!(letter, GAP | '_' | '-' | ' ' | '.' | ',');
    let mut output = String::new();
    let mut rest = name.as_str();
    while !rest.is_empty() {
        let word = rest.find(joint).unwrap_or(rest.len());
        output.push_str(&rest[..word]);
        rest = &rest[word..];
        let end = rest.find(|letter| !joint(letter)).unwrap_or(rest.len());
        let run = &rest[..end];
        rest = &rest[end..];
        if !run.contains(GAP) {
            output.push_str(run);
        } else if !output.is_empty() && !rest.is_empty() {
            output.extend(run.chars().find(|letter| *letter != GAP));
        }
    }
    output
        .trim_matches(|letter: char| letter == ' ' || letter == '.')
        .to_owned()
}

fn shorten(name: &str, max: usize) -> String {
    let mut bytes = 0;
    let short: String = name
        .chars()
        .take(max)
        .take_while(|letter| {
            bytes += letter.len_utf8();
            bytes <= MAX_BYTES
        })
        .collect();
    short.trim_end_matches([' ', '.']).to_owned()
}
