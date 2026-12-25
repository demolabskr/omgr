//! XLSX에 붙인 그림. 어느 시트의 어느 셀 위에 있는지와 내용을 준다. 그림은 풀거나 그리지 않는다.

use std::collections::HashMap;
use std::io::Read as _;

use quick_xml::events::Event;
use serde::{Deserialize, Serialize};

use crate::error::{FileError, Limits};
use crate::read::XlsxRead;
use crate::xlsx::{Package, damaged, unescaped, xml};

/// 알려 주는 그림의 최대 수.
const MAX_PICTURES: usize = 1_000;
/// 그림의 이름과 설명을 자르는 길이.
const MAX_NAME: usize = 200;

/// 그림 하나. 행과 열은 1부터 센 왼쪽 위 셀이다.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct Picture {
    /// 내용을 읽을 때 쓰는 이름. 같은 그림을 여러 곳에 붙이면 같다.
    pub id: String,
    pub sheet: String,
    pub row: u32,
    pub column: u32,
    /// 파일에 적힌 이름이나 설명.
    pub name: String,
    /// `image/png`처럼 내용으로 알아본 형식.
    #[serde(rename = "type")]
    pub kind: String,
    pub bytes: u64,
}

/// 내용의 앞부분으로 알아본다. 확장자는 믿지 않는다. 스크립트를 담을 수 있는 SVG는 주지 않는다.
fn kind_of(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(b"\x89PNG\r\n\x1A\n") {
        Some("image/png")
    } else if head.starts_with(b"\xFF\xD8\xFF") {
        Some("image/jpeg")
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if head.starts_with(b"BM") {
        Some("image/bmp")
    } else if head.len() >= 12 && head.starts_with(b"RIFF") && &head[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// 그림을 붙인 자리와 관계의 id.
#[derive(Default)]
struct Anchor {
    row: u32,
    column: u32,
    name: String,
    relation: Option<String>,
}

impl Package<'_> {
    /// 시트에 붙인 그림. 숨겨서 읽지 않는 시트의 그림은 주지 않는다.
    pub(crate) fn pictures(&mut self, options: &XlsxRead) -> Result<Vec<Picture>, FileError> {
        let sheets: Vec<(String, String)> = self
            .sheets
            .iter()
            .filter(|sheet| options.hidden_sheets || !sheet.hidden)
            .map(|sheet| (sheet.name.clone(), sheet.path.clone()))
            .collect();
        let mut found = Vec::new();
        let mut known: HashMap<String, Option<(String, u64)>> = HashMap::new();
        for (sheet, path) in sheets {
            let drawings = self
                .relations(&path)?
                .into_values()
                .filter(|(kind, _)| kind.ends_with("/drawing"));
            for (_, drawing) in drawings {
                let anchors = self.anchors(&drawing)?;
                let relations = self.relations(&drawing)?;
                for anchor in anchors {
                    let Some((_, id)) = anchor.relation.and_then(|id| relations.get(&id)) else {
                        continue;
                    };
                    if !known.contains_key(id) {
                        let look = self.picture_head(id)?;
                        known.insert(id.clone(), look);
                    }
                    let Some(Some((kind, bytes))) = known.get(id) else {
                        continue;
                    };
                    if found.len() >= MAX_PICTURES {
                        return Ok(found);
                    }
                    found.push(Picture {
                        id: id.clone(),
                        sheet: sheet.clone(),
                        row: anchor.row.saturating_add(1),
                        column: anchor.column.saturating_add(1),
                        name: anchor.name,
                        kind: kind.clone(),
                        bytes: *bytes,
                    });
                }
            }
        }
        Ok(found)
    }

    /// 알아볼 수 있는 그림이면 형식과 크기.
    fn picture_head(&mut self, path: &str) -> Result<Option<(String, u64)>, FileError> {
        let Some(size) = self.size(path)? else {
            return Ok(None);
        };
        let mut head = Vec::new();
        if let Some(part) = self.part(path)? {
            part.take(12).read_to_end(&mut head).map_err(damaged)?;
        }
        Ok(kind_of(&head).map(|kind| (kind.to_owned(), size)))
    }

    /// 그림의 내용. 파일에 적힌 크기를 믿지 않고 한도까지만 푼다.
    pub(crate) fn picture(&mut self, id: &str, limits: &Limits) -> Result<Vec<u8>, FileError> {
        let missing = || FileError::option("picture");
        if !id.to_ascii_lowercase().starts_with("xl/media/") {
            return Err(missing());
        }
        let most = limits.bytes as u64;
        let mut bytes = Vec::new();
        let part = self.part(id)?.ok_or_else(missing)?;
        part.take(most + 1)
            .read_to_end(&mut bytes)
            .map_err(damaged)?;
        if bytes.len() as u64 > most {
            return Err(FileError::limit("bytes"));
        }
        kind_of(&bytes).ok_or_else(missing)?;
        Ok(bytes)
    }

    fn anchors(&mut self, path: &str) -> Result<Vec<Anchor>, FileError> {
        let Some(part) = self.part(path)? else {
            return Ok(Vec::new());
        };
        let mut reader = xml(part);
        let mut buffer = Vec::new();
        let mut found = Vec::new();
        let mut anchor = Anchor::default();
        // 왼쪽 위(`from`)의 자리만 쓴다. `to`에도 같은 이름의 요소가 있다.
        let (mut from, mut field) = (false, None);
        loop {
            buffer.clear();
            match reader.read_event_into(&mut buffer).map_err(damaged)? {
                Event::Start(element) | Event::Empty(element) => {
                    match element.local_name().into_inner() {
                        "twoCellAnchor" | "oneCellAnchor" | "absoluteAnchor" => {
                            anchor = Anchor::default();
                        }
                        "from" => from = true,
                        "row" if from => field = Some(true),
                        "col" if from => field = Some(false),
                        "cNvPr" => {
                            let own = |name| unescaped(&element, name).filter(|t| !t.is_empty());
                            let name = own("descr").or_else(|| own("name")).unwrap_or_default();
                            anchor.name = name.chars().take(MAX_NAME).collect();
                        }
                        // 묶은 도형 안의 그림은 하나의 자리에 여럿일 수 있다.
                        "blip" => {
                            found.push(Anchor {
                                relation: unescaped(&element, "embed"),
                                name: anchor.name.clone(),
                                ..anchor
                            });
                            if found.len() >= MAX_PICTURES {
                                return Ok(found);
                            }
                        }
                        _ => {}
                    }
                }
                Event::Text(content) => {
                    if let Some(row) = field.take() {
                        let number = content.as_ref().trim().parse::<u32>().unwrap_or(0);
                        *(if row {
                            &mut anchor.row
                        } else {
                            &mut anchor.column
                        }) = number;
                    }
                }
                Event::End(element) => {
                    if element.local_name().into_inner() == "from" {
                        from = false;
                    }
                }
                Event::Eof => return Ok(found),
                _ => {}
            }
        }
    }
}
