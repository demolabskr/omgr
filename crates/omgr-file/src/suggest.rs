//! 머리글과 표의 열을 견준다.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::convert::ValueType;

/// 가져올 열.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Target {
    pub key: String,
    pub title: String,
    pub aliases: Vec<String>,
    pub required: bool,
    #[serde(rename = "type")]
    pub kind: ValueType,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Match {
    /// 제목이나 키가 같다.
    Exact,
    Alias,
    /// 이름이 비슷하기만 하다. 추천만 한다.
    Similar,
    /// 같은 이름이 둘 이상이거나 한 열에 둘 이상이 맞는다.
    Ambiguous,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Suggestion {
    /// 머리글의 이름.
    pub header: String,
    /// 머리글의 순번. 0부터 센다. 열을 연결할 때 이 번호를 쓴다.
    pub index: usize,
    /// 열의 키.
    pub target: String,
    #[serde(rename = "match")]
    pub kind: Match,
}

impl Suggestion {
    /// 사용자에게 묻지 않고 연결해도 되는지.
    pub fn is_certain(&self) -> bool {
        matches!(self.kind, Match::Exact | Match::Alias)
    }
}

/// 머리글 하나에 추천하는 비슷한 열의 수.
const MAX_SIMILAR: usize = 3;
/// 비슷한지 볼 이름의 길이. 긴 글은 이름이 아니다.
const MAX_LETTERS: usize = 60;

/// 앞뒤 공백, 대소문자와 전각·반각의 차이를 없앤다.
fn fold(name: &str) -> String {
    name.chars()
        .map(|letter| match letter {
            '\u{3000}' | '\u{A0}' => ' ',
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(u32::from(letter) - 0xFEE0).unwrap_or(letter),
            _ => letter,
        })
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .trim()
        .to_owned()
}

/// 글자와 숫자만 남긴다.
fn core(name: &str) -> Vec<char> {
    name.chars()
        .filter(|letter| letter.is_alphanumeric())
        .take(MAX_LETTERS)
        .collect()
}

/// 이름이 겹쳐 붙은 ` (2)`를 뗀 이름. 떼어 낸 이름의 머리글도 있을 때만 뗀다.
fn base<'a>(name: &'a str, names: &HashSet<&str>) -> &'a str {
    name.strip_suffix(')')
        .and_then(|name| name.rsplit_once(" ("))
        .filter(|(base, number)| number.bytes().all(|b| b.is_ascii_digit()) && names.contains(base))
        .map_or(name, |(base, _)| base)
}

/// 머리글마다 맞는 열을 찾는다. 맞는 열이 없는 머리글은 결과에 없다.
///
/// 제목과 키가 같은 열을 먼저 찾고 남은 열에서 별칭을 찾는다. 제목이 같은 머리글이 있는 열에
/// 별칭도 맞는 머리글이 또 있으면, 제목 쪽은 그대로 `exact`이고 별칭 쪽만 `ambiguous`다.
/// `주문 번호`와 `No.`가 함께 있는 흔한 파일에서 늘 되묻지 않기 위해서다.
pub fn suggest(headers: &[String], targets: &[Target]) -> Vec<Suggestion> {
    let all: HashSet<&str> = headers.iter().map(String::as_str).collect();
    let folded: Vec<String> = headers.iter().map(|name| fold(base(name, &all))).collect();
    let mut found = Vec::new();
    let mut used_headers = HashSet::new();
    let mut used_targets: HashSet<usize> = HashSet::new();

    for tier in [Match::Exact, Match::Alias] {
        let mut names: HashMap<String, Vec<usize>> = HashMap::new();
        for (index, target) in targets.iter().enumerate() {
            let mut own: Vec<String> = match tier {
                Match::Exact => vec![fold(&target.title), fold(&target.key)],
                _ => target.aliases.iter().map(|alias| fold(alias)).collect(),
            };
            own.sort_unstable();
            own.dedup();
            for name in own.into_iter().filter(|name| !name.is_empty()) {
                names.entry(name).or_default().push(index);
            }
        }
        let pairs: Vec<(usize, usize)> = folded
            .iter()
            .enumerate()
            .filter(|(header, _)| !used_headers.contains(header))
            .filter_map(|(header, name)| names.get(name).map(|targets| (header, targets)))
            .flat_map(|(header, targets)| targets.iter().map(move |target| (header, *target)))
            .collect();
        for (header, target) in &pairs {
            let alone = pairs.iter().filter(|(other, _)| other == header).count() == 1
                && pairs.iter().filter(|(_, other)| other == target).count() == 1
                && !used_targets.contains(target);
            found.push((
                *header,
                *target,
                if alone { tier } else { Match::Ambiguous },
            ));
        }
        used_headers.extend(pairs.iter().map(|(header, _)| *header));
        used_targets.extend(pairs.iter().map(|(_, target)| *target));
    }

    for (header, name) in folded.iter().enumerate() {
        if used_headers.contains(&header) {
            continue;
        }
        let name = core(name);
        let mut scores: Vec<(usize, usize)> = targets
            .iter()
            .enumerate()
            .filter(|(index, _)| !used_targets.contains(index))
            .filter_map(|(index, target)| {
                [&target.title, &target.key]
                    .into_iter()
                    .chain(&target.aliases)
                    .filter_map(|other| distance(&name, &core(&fold(other))))
                    .min()
                    .map(|score| (score, index))
            })
            .collect();
        scores.sort_unstable();
        found.extend(
            scores
                .into_iter()
                .take(MAX_SIMILAR)
                .map(|(_, target)| (header, target, Match::Similar)),
        );
    }
    found.sort_by_key(|(header, ..)| *header);
    found
        .into_iter()
        .map(|(header, target, kind)| Suggestion {
            header: headers[header].clone(),
            index: header,
            target: targets[target].key.clone(),
            kind,
        })
        .collect()
}

/// 비슷하면 다른 정도. 띄어쓰기와 기호만 다르면 0, 한쪽이 다른 쪽을 품으면 남는 글자 수,
/// 아니면 고쳐야 할 글자 수가 긴 쪽의 1/4까지일 때만 비슷하다고 본다.
fn distance(left: &[char], right: &[char]) -> Option<usize> {
    let (short, long) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    if short.is_empty() {
        return None;
    }
    if short.len() >= 2 && long.windows(short.len()).any(|part| part == short) {
        return Some(long.len() - short.len());
    }
    let mut line: Vec<usize> = (0..=short.len()).collect();
    for (row, letter) in long.iter().enumerate() {
        let mut corner = row;
        line[0] = row + 1;
        for (column, other) in short.iter().enumerate() {
            let next = (corner + usize::from(letter != other))
                .min(line[column] + 1)
                .min(line[column + 1] + 1);
            corner = line[column + 1];
            line[column + 1] = next;
        }
    }
    let edits = line[short.len()];
    (edits <= long.len() / 4).then_some(edits)
}
