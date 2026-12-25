//! 글자 인코딩의 감지, 읽기와 쓰기.

use std::borrow::Cow;

use encoding_rs::{
    DecoderResult, EUC_KR, EncoderResult, Encoding, GB18030, SHIFT_JIS, UTF_8, UTF_16BE, UTF_16LE,
    WINDOWS_1252,
};
use serde::{Deserialize, Serialize};

use crate::error::{ErrorCode, FileError, Position};

const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";
const LE_BOM: &[u8] = b"\xFF\xFE";
const BE_BOM: &[u8] = b"\xFE\xFF";

/// 감지한 인코딩. `sure`가 `false`면 사용자가 미리보기를 견줘 고른다.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct EncodingGuess {
    pub name: String,
    pub sure: bool,
}

fn guess(name: &str, sure: bool) -> EncodingGuess {
    EncodingGuess {
        name: name.to_owned(),
        sure,
    }
}

/// 옵션에 적은 이름을 해석한 것.
#[derive(Clone, Copy)]
pub(crate) struct Charset {
    encoding: &'static Encoding,
    bom: bool,
    /// KS X 1001 밖의 글자를 쓰지 않는다. 확장 완성형을 모르는 프로그램에서 깨지기 때문이다.
    strict_korean: bool,
}

impl Charset {
    pub(crate) fn find(name: &str) -> Option<Self> {
        let lower = name.trim().to_ascii_lowercase();
        let (encoding, bom) = match lower.as_str() {
            "utf-8" | "utf8" => (UTF_8, false),
            "utf-8-bom" => (UTF_8, true),
            "cp949" | "euc-kr" => (EUC_KR, false),
            // 엑셀은 BOM이 없는 UTF-16 파일을 알아보지 못한다.
            "utf-16le" | "utf-16" => (UTF_16LE, true),
            "utf-16be" => (UTF_16BE, true),
            // `replacement`는 디코딩할 수 없는 인코딩의 자리다.
            _ => (Encoding::for_label_no_replacement(lower.as_bytes())?, false),
        };
        Some(Self {
            encoding,
            bom,
            strict_korean: lower == "euc-kr",
        })
    }

    /// 읽을 때는 `euc-kr`도 확장 완성형까지 받는다. 그렇게 적힌 파일 대부분이 실제로는 CP949다.
    pub(crate) fn decode(self, bytes: &[u8]) -> Result<Cow<'_, str>, FileError> {
        let (start, bytes) = strip_bom(self.encoding, bytes);
        if self.encoding == UTF_8 {
            return match std::str::from_utf8(bytes) {
                Ok(text) => Ok(Cow::Borrowed(text)),
                Err(error) => Err(invalid(start + error.valid_up_to())),
            };
        }
        if let Some(text) = self
            .encoding
            .decode_without_bom_handling_and_without_replacement(bytes)
        {
            return Ok(text);
        }
        // 실패했을 때만 위치를 찾는다.
        let mut decoder = self.encoding.new_decoder_without_bom_handling();
        let mut read = 0;
        let mut buffer = String::with_capacity(8 * 1024);
        loop {
            buffer.clear();
            let (result, used) =
                decoder.decode_to_string_without_replacement(&bytes[read..], &mut buffer, true);
            read += used;
            match result {
                DecoderResult::OutputFull => {}
                DecoderResult::InputEmpty => return Err(invalid(start + read)),
                DecoderResult::Malformed(length, after) => {
                    let back = usize::from(length) + usize::from(after);
                    return Err(invalid(start + read.saturating_sub(back)));
                }
            }
        }
    }

    pub(crate) fn begin(self, output: &mut Vec<u8>) {
        if self.bom {
            output.extend_from_slice(match self.encoding {
                encoding if encoding == UTF_16LE => LE_BOM,
                encoding if encoding == UTF_16BE => BE_BOM,
                _ => UTF8_BOM,
            });
        }
    }

    /// 쓸 수 없는 글자가 있으면 `false`. 그때 `output`은 앞부분만 채워져 있다.
    pub(crate) fn encode(self, text: &str, output: &mut Vec<u8>) -> bool {
        if self.encoding == UTF_8 {
            output.extend_from_slice(text.as_bytes());
        } else if self.encoding == UTF_16LE {
            output.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        } else if self.encoding == UTF_16BE {
            output.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
        } else {
            let start = output.len();
            let mut encoder = self.encoding.new_encoder();
            let mut read = 0;
            loop {
                let room = encoder
                    .max_buffer_length_from_utf8_without_replacement(text.len() - read)
                    .unwrap_or(text.len() * 4);
                output.reserve(room.max(16));
                let (result, used) = encoder.encode_from_utf8_to_vec_without_replacement(
                    &text[read..],
                    output,
                    true,
                );
                read += used;
                match result {
                    EncoderResult::InputEmpty => break,
                    EncoderResult::OutputFull => {}
                    EncoderResult::Unmappable(_) => return false,
                }
            }
            if self.strict_korean {
                return standard_korean(&output[start..]);
            }
        }
        true
    }
}

/// 두 바이트가 모두 KS X 1001의 범위인지.
fn standard_korean(bytes: &[u8]) -> bool {
    let mut bytes = bytes.iter();
    while let Some(lead) = bytes.next() {
        if !lead.is_ascii() && !(*lead >= 0xA1 && bytes.next().is_some_and(|trail| *trail >= 0xA1))
        {
            return false;
        }
    }
    true
}

fn invalid(offset: usize) -> FileError {
    FileError::new(ErrorCode::EncodingInvalid).at(Position::offset(offset))
}

fn strip_bom<'a>(encoding: &'static Encoding, bytes: &'a [u8]) -> (usize, &'a [u8]) {
    let bom = if encoding == UTF_8 {
        UTF8_BOM
    } else if encoding == UTF_16LE {
        LE_BOM
    } else if encoding == UTF_16BE {
        BE_BOM
    } else {
        return (0, bytes);
    };
    match bytes.strip_prefix(bom) {
        Some(rest) => (bom.len(), rest),
        None => (0, bytes),
    }
}

/// 글자 파일의 인코딩을 찾는다. 글자 파일로 볼 수 없으면 비어 있다.
///
/// BOM, UTF-16의 모양, UTF-8의 유효성과 CP949의 유효성을 차례로 본다. 영문만 든 UTF-16은 UTF-8로도
/// 유효하므로 0 바이트가 있으면 UTF-16의 모양을 먼저 본다.
pub(crate) fn detect(bytes: &[u8]) -> Vec<EncodingGuess> {
    for (bom, name) in [
        (UTF8_BOM, "utf-8-bom"),
        (LE_BOM, "utf-16le"),
        (BE_BOM, "utf-16be"),
    ] {
        if bytes.starts_with(bom) {
            return vec![guess(name, true)];
        }
    }
    if bytes.contains(&0) {
        return wide(bytes);
    }
    // 글자 파일에 없는 제어 문자. 탭, 줄바꿈과 새 쪽은 남긴다.
    if bytes
        .iter()
        .any(|b| matches!(b, 1..=8 | 0x0E..=0x1A | 0x1C..=0x1F))
    {
        return Vec::new();
    }
    let korean = EUC_KR.decode_without_bom_handling_and_without_replacement(bytes);
    if let Ok(text) = std::str::from_utf8(bytes) {
        // 두 바이트 글자만 있으면 CP949로 쓴 한글이 우연히 UTF-8로도 유효할 수 있다.
        let doubtful = !text.is_ascii()
            && !text.chars().any(|c| c.len_utf8() > 2)
            && korean
                .as_deref()
                .is_some_and(|text| hangul_share(text) >= 0.8);
        return if doubtful {
            vec![guess("utf-8", false), guess("cp949", false)]
        } else {
            vec![guess("utf-8", true)]
        };
    }
    if let Some(text) = &korean
        && hangul_share(text) >= 0.8
    {
        return vec![guess("cp949", true)];
    }
    let mut found = Vec::new();
    if korean.is_some() {
        found.push(guess("cp949", false));
    }
    for (encoding, name) in [
        (SHIFT_JIS, "shift_jis"),
        (GB18030, "gb18030"),
        (WINDOWS_1252, "windows-1252"),
    ] {
        if encoding
            .decode_without_bom_handling_and_without_replacement(bytes)
            .is_some()
        {
            found.push(guess(name, false));
        }
    }
    found
}

/// 아스키가 아닌 글자 가운데 한글의 비율. 한글 CSV에 가끔 섞이는 기호와 한자는 봐준다.
fn hangul_share(text: &str) -> f64 {
    let (mut all, mut hangul) = (0_usize, 0_usize);
    for letter in text.chars().filter(|c| !c.is_ascii()) {
        all += 1;
        hangul += usize::from(matches!(letter, '가'..='힣'));
    }
    if all == 0 {
        0.0
    } else {
        hangul as f64 / all as f64
    }
}

/// BOM이 없는 UTF-16. 구분자와 줄바꿈 같은 아스키의 위쪽 바이트가 0인 것을 본다.
fn wide(bytes: &[u8]) -> Vec<EncodingGuess> {
    let plain = |high: u8, low: u8| high == 0 && matches!(low, b'\t' | b'\n' | b'\r' | b' '..=b'~');
    let (mut little, mut big) = (0_usize, 0_usize);
    for pair in bytes.as_chunks::<2>().0 {
        little += usize::from(plain(pair[1], pair[0]));
        big += usize::from(plain(pair[0], pair[1]));
    }
    let readable = |encoding: &'static Encoding| {
        bytes.len().is_multiple_of(2)
            && encoding
                .decode_without_bom_handling_and_without_replacement(bytes)
                .is_some_and(|text| !text.contains('\0'))
    };
    let little = little > 0 && readable(UTF_16LE);
    let big = big > 0 && readable(UTF_16BE);
    let sure = little != big;
    let mut found = Vec::new();
    if little {
        found.push(guess("utf-16le", sure));
    }
    if big {
        found.push(guess("utf-16be", sure));
    }
    found
}

/// 고른 인코딩이나 감지한 첫 후보로 읽는다. 후보가 불확실한지도 알린다.
pub(crate) fn decode<'a>(
    bytes: &'a [u8],
    chosen: Option<&str>,
) -> Result<(Cow<'a, str>, EncodingGuess), FileError> {
    let guess = match chosen {
        Some(name) => guess(name, true),
        None => detect(bytes).into_iter().next().ok_or_else(|| invalid(0))?,
    };
    let charset = Charset::find(&guess.name).ok_or_else(|| FileError::option("csv.encoding"))?;
    Ok((charset.decode(bytes)?, guess))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
mod tests {
    use super::*;

    fn encoded(name: &str, text: &str) -> Vec<u8> {
        let mut output = Vec::new();
        assert!(Charset::find(name).unwrap().encode(text, &mut output));
        output
    }

    fn names(bytes: &[u8]) -> Vec<(String, bool)> {
        detect(bytes)
            .into_iter()
            .map(|g| (g.name, g.sure))
            .collect()
    }

    #[test]
    fn detects_in_order() {
        let text = "번호,이름\r\n0012,가상구매자\r\n";
        assert_eq!(names(text.as_bytes()), [("utf-8".into(), true)]);
        assert_eq!(names(&encoded("cp949", text)), [("cp949".into(), true)]);
        assert_eq!(
            names(&encoded("utf-16le", text)),
            [("utf-16le".into(), true)]
        );
        assert_eq!(
            names(&encoded("utf-16be", text)),
            [("utf-16be".into(), true)]
        );
        assert_eq!(names(b"a,b\n1,2\n"), [("utf-8".into(), true)]);
        assert!(names(&[1, 2, 3, 0, 0, 0]).is_empty());
    }

    #[test]
    fn lists_every_candidate_when_unsure() {
        // 프랑스어를 windows-1252로 쓴 자료
        let found = names(b"nom,ville\ncaf\xE9,Orl\xE9ans\n");
        assert!(found.iter().all(|(_, sure)| !sure));
        assert!(found.iter().any(|(name, _)| name == "windows-1252"));
        // CP949 두 글자가 UTF-8로도 유효하다.
        let both = [0xC2, 0xB0, 0xC3, 0xB5];
        assert!(std::str::from_utf8(&both).is_ok());
        assert_eq!(
            names(&both).len(),
            if hangul_share(&EUC_KR.decode(&both).0) >= 0.8 {
                2
            } else {
                1
            }
        );
    }

    #[test]
    fn reports_the_first_bad_byte() {
        let error = Charset::find("utf-8")
            .unwrap()
            .decode(b"ab\xFFc")
            .unwrap_err();
        assert_eq!(error.at.unwrap().offset, Some(2));
        let error = Charset::find("cp949")
            .unwrap()
            .decode(b"abc\xFF\xFF")
            .unwrap_err();
        assert_eq!(error.at.unwrap().offset, Some(3));
    }

    #[test]
    fn strict_korean_refuses_extended_letters() {
        let mut output = Vec::new();
        assert!(!Charset::find("euc-kr").unwrap().encode("똠", &mut output));
        output.clear();
        assert!(Charset::find("cp949").unwrap().encode("똠", &mut output));
        output.clear();
        assert!(
            Charset::find("euc-kr")
                .unwrap()
                .encode("가상구매자", &mut output)
        );
        assert!(!Charset::find("cp949").unwrap().encode("😀", &mut output));
        assert!(Charset::find("없는이름").is_none());
    }
}
