//! 소문자 변환, 빠른 검색의 낱말 비교와 강조 위치.

/// 첫소리 자음. 음절의 첫소리 번호와 순서가 같다.
const INITIALS: [char; 19] = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ',
    'ㅌ', 'ㅍ', 'ㅎ',
];
/// 첫소리 하나로 시작하는 음절의 수.
const PER_INITIAL: u32 = 588;

/// 글자마다 소문자로 바꾼다. `str::to_lowercase`는 앞뒤 글자를 보고 다르게 바꾸는 문자가 있어
/// 낱말의 일부를 비교하거나 원문의 위치를 되찾을 수 없다.
fn fold(text: &str) -> impl Iterator<Item = char> {
    text.chars().flat_map(char::to_lowercase)
}

/// `buffer`를 비우고 소문자로 바꾼 글을 담는다.
pub(crate) fn fold_into(text: &str, buffer: &mut String) {
    buffer.clear();
    buffer.extend(fold(text));
}

/// 빠른 검색의 낱말 하나.
pub(crate) struct Word(Vec<char>);

impl Word {
    pub(crate) fn split(search: &str) -> Vec<Self> {
        search
            .split_whitespace()
            .map(|word| Self(fold(word).collect()))
            .collect()
    }

    /// 소문자로 바꾼 글에서 일치하는 모든 시작 위치.
    fn positions(&self, text: &[char]) -> impl Iterator<Item = usize> {
        // 낱말은 비어 있지 않으므로 `windows`의 크기는 1 이상이다.
        text.windows(self.0.len())
            .enumerate()
            .filter(|(_, part)| {
                part.iter()
                    .zip(&self.0)
                    .all(|(&letter, &wanted)| letter_matches(letter, wanted))
            })
            .map(|(start, _)| start)
    }
}

fn letter_matches(letter: char, wanted: char) -> bool {
    letter == wanted
        || matches!(letter, '가'..='힣')
            && INITIALS.get(((u32::from(letter) - u32::from('가')) / PER_INITIAL) as usize)
                == Some(&wanted)
}

/// 한 행에서 모든 낱말을 찾는다. 열마다 새로 할당하지 않도록 공간을 돌려쓴다.
pub(crate) struct Finder {
    words: Vec<Word>,
    found: Vec<bool>,
    text: Vec<char>,
}

impl Finder {
    pub(crate) fn new(search: &str) -> Self {
        let words = Word::split(search);
        Self {
            found: vec![false; words.len()],
            words,
            text: Vec::new(),
        }
    }

    /// 모든 낱말이 각각 한 곳 이상에 있는지 본다.
    pub(crate) fn matches<'a>(&mut self, texts: impl Iterator<Item = &'a str>) -> bool {
        if self.words.is_empty() {
            return true;
        }
        self.found.fill(false);
        for text in texts {
            self.text.clear();
            self.text.extend(fold(text));
            for (word, found) in self.words.iter().zip(&mut self.found) {
                *found = *found || word.positions(&self.text).next().is_some();
            }
            if self.found.iter().all(|found| *found) {
                return true;
            }
        }
        false
    }
}

/// 빠른 검색의 낱말과 일치한 부분. UTF-16 단위의 `[시작, 끝)`이고 겹치면 합친다.
pub fn highlight(text: &str, search: &str) -> Vec<(u32, u32)> {
    let words = Word::split(search);
    if words.is_empty() {
        return Vec::new();
    }
    // 소문자로 바꾸면 글자 수가 늘어날 수 있어 바꾼 글자마다 원문의 범위를 기억한다.
    let mut folded = Vec::new();
    let mut origins = Vec::new();
    let mut start = 0_u32;
    for letter in text.chars() {
        let end = start.saturating_add(letter.len_utf16() as u32);
        for lower in letter.to_lowercase() {
            folded.push(lower);
            origins.push((start, end));
        }
        start = end;
    }
    let mut found: Vec<(u32, u32)> = words
        .iter()
        .flat_map(|word| {
            let origins = &origins;
            word.positions(&folded)
                .map(move |at| (origins[at].0, origins[at + word.0.len() - 1].1))
        })
        .collect();
    found.sort_unstable();
    let mut merged: Vec<(u32, u32)> = Vec::new();
    for (start, end) in found {
        match merged.last_mut() {
            Some(last) if start < last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
}
