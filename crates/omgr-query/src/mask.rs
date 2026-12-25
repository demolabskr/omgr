//! 원문을 가리는 규칙. 서버는 응답을 만들 때, 브라우저는 받은 값을 보관하기 전에 쓴다.
//! 이미 가린 값에 다시 적용해도 바뀌지 않는다. 별표 수로 원래 길이를 드러내지 않는다.

use serde::Deserialize;

/// 규칙에 맞지 않는 값은 모두 이렇게 가린다.
const ALL: &str = "******";
const PART: &str = "****";

/// 앞뒤에서 남길 글자 수.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Keep {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(try_from = "AnyRule")]
pub enum MaskRule {
    Name,
    Phone,
    Email,
    Address,
    Account,
    Text,
    Custom(Keep),
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Name,
    Phone,
    Email,
    Address,
    Account,
    Text,
    Custom,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FullRule {
    kind: Kind,
    keep: Option<Keep>,
}

/// `"phone"`이나 `{ "kind": "custom", "keep": { "end": 4 } }`로 적는다.
#[derive(Deserialize)]
#[serde(untagged)]
enum AnyRule {
    Kind(Kind),
    Full(FullRule),
}

impl TryFrom<AnyRule> for MaskRule {
    type Error = &'static str;

    fn try_from(rule: AnyRule) -> Result<Self, Self::Error> {
        let (kind, keep) = match rule {
            AnyRule::Kind(kind) => (kind, None),
            AnyRule::Full(FullRule { kind, keep }) => (kind, keep),
        };
        match (kind, keep) {
            (Kind::Custom, Some(keep)) => Ok(Self::Custom(keep)),
            (Kind::Custom, None) | (_, Some(_)) => Err("keep"),
            (Kind::Name, None) => Ok(Self::Name),
            (Kind::Phone, None) => Ok(Self::Phone),
            (Kind::Email, None) => Ok(Self::Email),
            (Kind::Address, None) => Ok(Self::Address),
            (Kind::Account, None) => Ok(Self::Account),
            (Kind::Text, None) => Ok(Self::Text),
        }
    }
}

/// 값을 가린다. 빈 글자는 그대로 둔다.
pub fn mask(rule: MaskRule, value: &str) -> String {
    let value = value.trim();
    if value.is_empty() {
        return String::new();
    }
    let masked = match rule {
        MaskRule::Name => Some(name(value)),
        MaskRule::Phone => phone(value),
        MaskRule::Email => email(value),
        MaskRule::Address => address(value),
        MaskRule::Account => account(value),
        MaskRule::Text => None,
        MaskRule::Custom(keep) => custom(value, keep),
    };
    masked.unwrap_or_else(|| ALL.to_owned())
}

fn name(value: &str) -> String {
    let mut chars = value.chars();
    let first = chars.next().unwrap_or('*');
    match (chars.next(), chars.next_back()) {
        (None, _) => "*".to_owned(),
        (Some(_), None) => format!("{first}*"),
        (Some(_), Some(last)) => format!("{first}*{last}"),
    }
}

fn digits(value: &str) -> String {
    value.chars().filter(char::is_ascii_digit).collect()
}

/// 구분 기호로 나눈 첫 마디. 구분하지 않은 번호면 앞의 `length`자다.
fn lead(value: &str, numbers: &str, length: usize) -> Option<String> {
    let parts: Vec<&str> = value
        .split(['-', ' ', '.', '(', ')'])
        .filter(|part| !part.is_empty())
        .collect();
    let first = *parts.first()?;
    if parts.len() == 1 {
        return Some(numbers.chars().take(length).collect());
    }
    let count = digits(first).len();
    ((1..=6).contains(&count)
        && first
            .chars()
            .all(|letter| letter.is_ascii_digit() || letter == '+'))
    .then(|| first.to_owned())
}

/// 앞서 가린 `앞-****-뒤` 모양인지. 앞 마디의 숫자는 `most`개까지고 `tail`은 뒤 마디가 맞는지 본다.
fn is_masked(value: &str, most: usize, tail: impl Fn(&str) -> bool) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    matches!(parts[..], [lead, PART, last]
        if (1..=most).contains(&digits(lead).len())
            && lead.chars().all(|letter| letter.is_ascii_digit() || letter == '+')
            && tail(last))
}

fn phone(value: &str) -> Option<String> {
    let four = |text: &str| text.len() == 4 && text.bytes().all(|letter| letter.is_ascii_digit());
    if is_masked(value, 4, four) {
        return Some(value.to_owned());
    }
    let numbers = digits(value);
    if !(9..=15).contains(&numbers.len()) || value.contains('*') {
        return None;
    }
    let lead = lead(
        value,
        &numbers,
        if numbers.starts_with("02") { 2 } else { 3 },
    )?;
    // 앞 마디가 길면 가운데가 드러난다.
    if digits(&lead).len() > 4 {
        return None;
    }
    Some(format!("{lead}-{PART}-{}", &numbers[numbers.len() - 4..]))
}

fn email(value: &str) -> Option<String> {
    let (local, domain) = value.rsplit_once('@')?;
    if local.is_empty() || !domain.contains('.') || domain.contains(char::is_whitespace) {
        return None;
    }
    if local.ends_with("***") && local.chars().count() <= 5 {
        return Some(value.to_owned());
    }
    let shown: String = if local.chars().count() > 2 {
        local.chars().take(2).collect()
    } else {
        String::new()
    };
    Some(format!("{shown}***@{domain}"))
}

fn address(value: &str) -> Option<String> {
    let words: Vec<&str> = value.split_whitespace().collect();
    match words[..] {
        [] | [_] => None,
        [first, _] => Some(format!("{first} {PART}")),
        [first, second, ..] => Some(format!("{first} {second} {PART}")),
    }
}

fn account(value: &str) -> Option<String> {
    if is_masked(value, 6, |last| last == PART) {
        return Some(value.to_owned());
    }
    let numbers = digits(value);
    if numbers.len() < 7 || value.contains('*') {
        return None;
    }
    let lead = lead(value, &numbers, 3)?;
    Some(format!("{lead}-{PART}-{PART}"))
}

fn custom(value: &str, keep: Keep) -> Option<String> {
    // 다 가린 값에서 별표를 남길 글자로 세지 않는다.
    if value == ALL {
        return None;
    }
    let letters: Vec<char> = value.chars().collect();
    // 남길 글자가 값의 대부분이면 가린 뜻이 없다.
    if keep.start.saturating_add(keep.end) >= letters.len() {
        return None;
    }
    let start: String = letters[..keep.start].iter().collect();
    let end: String = letters[letters.len() - keep.end..].iter().collect();
    Some(format!("{start}{PART}{end}"))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn rule(text: &str) -> MaskRule {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn ac301_일곱_가지_규칙은_정한_부분만_남기고_다시_적용해도_같다() {
        let cases = [
            ("\"name\"", "김가상수", "김*수"),
            ("\"name\"", "김수", "김*"),
            ("\"name\"", "김", "*"),
            ("\"phone\"", "010-1234-5678", "010-****-5678"),
            ("\"phone\"", "01012345678", "010-****-5678"),
            ("\"phone\"", "0212345678", "02-****-5678"),
            ("\"phone\"", "+82 10 1234 5678", "+82-****-5678"),
            ("\"phone\"", "12345", "******"),
            ("\"phone\"", "010123456-78", "******"),
            ("\"email\"", "abcdef@example.com", "ab***@example.com"),
            ("\"email\"", "ab@example.com", "***@example.com"),
            ("\"email\"", "이메일 아님", "******"),
            (
                "\"address\"",
                "서울특별시 강남구 가상로 12 3층",
                "서울특별시 강남구 ****",
            ),
            ("\"address\"", "서울특별시 강남구", "서울특별시 ****"),
            ("\"address\"", "서울특별시강남구", "******"),
            ("\"account\"", "123-456-789012", "123-****-****"),
            ("\"account\"", "123456789012", "123-****-****"),
            ("\"text\"", "아무 글", "******"),
            (
                r#"{"kind":"custom","keep":{"end":5}}"#,
                "ORD-2026-4821",
                "****-4821",
            ),
            (
                r#"{"kind":"custom","keep":{"start":2,"end":2}}"#,
                "abcdefg",
                "ab****fg",
            ),
            (r#"{"kind":"custom","keep":{"end":9}}"#, "짧은 값", "******"),
            (r#"{"kind":"custom","keep":{"end":3}}"#, "값", "******"),
            ("\"phone\"", "123456789-****-5678", "******"),
            ("\"account\"", "1234567890-****-****", "******"),
        ];
        for (name, value, expected) in cases {
            let once = mask(rule(name), value);
            assert_eq!(once, expected, "{name} {value}");
            assert_eq!(
                mask(rule(name), &once),
                expected,
                "다시 가림: {name} {value}"
            );
        }
        assert_eq!(mask(MaskRule::Phone, "  "), "");
    }

    #[test]
    fn 잘못된_규칙은_받지_않는다() {
        for text in [
            "\"unknown\"",
            r#"{"kind":"custom"}"#,
            r#"{"kind":"phone","keep":{"end":4}}"#,
        ] {
            assert!(serde_json::from_str::<MaskRule>(text).is_err(), "{text}");
        }
    }
}
