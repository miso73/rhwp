//! 문서 요약(「파일 > 문서 정보 > 문서 요약」) 읽기·쓰기.
//!
//! - HWP5: `\005HwpSummaryInformation` 스트림(OLE 속성 집합, 한글 문서 파일 형식 5.0 표 7).
//!   제목 `PIDSI_TITLE`(2)·주제(3)·지은이(4)·키워드(5)·설명(6)·날짜 문자열
//!   `HWPPIDSI_DATE_STR`(0x14). 한컴은 이 문자열들을 `VT_LPWSTR`로 저장한다.
//! - HWPX: `Contents/content.hpf`의 `<opf:metadata>` — `opf:title`과
//!   `opf:meta name="subject|creator|description|keyword|date"`.
//!
//! 두 형식 모두 원본 바이트를 그대로 보존하던 자리(HWP 보조 스트림, HWPX 보조 엔트리)를
//! 고쳐 쓴다. 고친 항목 밖의 속성·메타(생성/수정 시각, 쪽 수, 마지막 저장자 등)는 그대로
//! 둔다. 한 형식으로 연 문서를 다른 형식으로 저장해도 요약이 따라가도록 두 자리를 함께
//! 갱신한다.

use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use serde::{Deserialize, Serialize};

use super::document::Document;

/// HWP5 요약 정보 스트림 경로(보조 스트림 목록에 저장되는 이름).
pub const HWP_SUMMARY_STREAM: &str = "/\u{5}HwpSummaryInformation";
/// HWPX 패키지 매니페스트 보조 엔트리 경로.
pub const HWPX_CONTENT_HPF: &str = "Contents/content.hpf";

const PID_TITLE: u32 = 0x02;
const PID_SUBJECT: u32 = 0x03;
const PID_AUTHOR: u32 = 0x04;
const PID_KEYWORDS: u32 = 0x05;
const PID_COMMENTS: u32 = 0x06;
const PID_DATE_STR: u32 = 0x14;
const VT_LPSTR: u32 = 0x001E;
const VT_LPWSTR: u32 = 0x001F;

/// 한컴 요약 정보 FMTID·CLSID `{9FA2B660-1061-11D4-B4C6-006097C09D8C}`(실문서 바이트 순서).
const HWP_SUMMARY_FMTID: [u8; 16] = [
    0x60, 0xb6, 0xa2, 0x9f, 0x61, 0x10, 0xd4, 0x11, 0xb4, 0xc6, 0x00, 0x60, 0x97, 0xc0, 0x9d, 0x8c,
];

/// 사용자가 고칠 수 있는 문서 요약 항목.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DocSummary {
    pub title: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub keywords: String,
    pub comments: String,
}

impl DocSummary {
    fn fields(&self) -> [(u32, &str); 6] {
        [
            (PID_TITLE, self.title.as_str()),
            (PID_SUBJECT, self.subject.as_str()),
            (PID_AUTHOR, self.author.as_str()),
            (PID_DATE_STR, self.date.as_str()),
            (PID_KEYWORDS, self.keywords.as_str()),
            (PID_COMMENTS, self.comments.as_str()),
        ]
    }
}

fn find_stream<'a>(doc: &'a Document) -> Option<&'a [u8]> {
    doc.extra_streams
        .iter()
        .find(|(path, _)| path.trim_start_matches(['/', '\u{5}']) == "HwpSummaryInformation")
        .map(|(_, data)| data.as_slice())
}

/// 문서의 요약 정보를 읽는다. HWPX 매니페스트가 있으면 그것을, 없으면 HWP 스트림을 본다.
pub fn read(doc: &Document) -> DocSummary {
    if let Some(hpf) = doc
        .hwpx_aux_entry(HWPX_CONTENT_HPF)
        .and_then(|b| std::str::from_utf8(b).ok())
    {
        if let Some(summary) = read_hpf_metadata(hpf) {
            return summary;
        }
    }
    find_stream(doc).map(read_property_set).unwrap_or_default()
}

/// 요약 정보를 문서에 쓴다(HWP 스트림과 HWPX 매니페스트 둘 다).
pub fn write(doc: &mut Document, summary: &DocSummary) {
    let stream = patch_property_set(find_stream(doc), summary);
    if let Some(entry) = doc
        .extra_streams
        .iter_mut()
        .find(|(path, _)| path.trim_start_matches(['/', '\u{5}']) == "HwpSummaryInformation")
    {
        entry.1 = stream;
    } else {
        doc.extra_streams
            .push((HWP_SUMMARY_STREAM.to_string(), stream));
    }

    let original = doc
        .hwpx_aux_entry(HWPX_CONTENT_HPF)
        .and_then(|b| std::str::from_utf8(b).ok())
        .map(str::to_owned);
    let hpf = patch_hpf(original.as_deref(), summary);
    if let Some(entry) = doc
        .hwpx_aux_entries
        .iter_mut()
        .find(|(path, _)| path == HWPX_CONTENT_HPF)
    {
        entry.1 = hpf.into_bytes();
    } else {
        doc.hwpx_aux_entries
            .push((HWPX_CONTENT_HPF.to_string(), hpf.into_bytes()));
    }
}

// ─── HWP5 OLE 속성 집합 ─────────────────────────────────────────────

fn u32_at(data: &[u8], offset: usize) -> Option<u32> {
    let bytes: [u8; 4] = data.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

/// 속성 집합의 첫 구역: (구역 시작, [(pid, 값 원문)]).
fn parse_first_section(data: &[u8]) -> Option<(usize, Vec<(u32, Vec<u8>)>)> {
    if data.get(..2) != Some(&[0xFE, 0xFF]) {
        return None;
    }
    let section = u32_at(data, 44)? as usize;
    let size = u32_at(data, section)? as usize;
    let count = u32_at(data, section + 4)? as usize;
    if count > 4096 || section.checked_add(size)? > data.len() || size < 8 + count * 8 {
        return None;
    }
    let mut entries = Vec::with_capacity(count);
    for i in 0..count {
        let pid = u32_at(data, section + 8 + i * 8)?;
        let off = u32_at(data, section + 12 + i * 8)? as usize;
        if off < 8 + count * 8 || off >= size {
            return None;
        }
        entries.push((pid, off));
    }
    // 값의 끝 = 그다음으로 큰 오프셋(없으면 구역 끝)
    let mut offsets: Vec<usize> = entries.iter().map(|(_, o)| *o).collect();
    offsets.sort_unstable();
    offsets.dedup();
    let props = entries
        .into_iter()
        .map(|(pid, off)| {
            let end = offsets.iter().copied().find(|o| *o > off).unwrap_or(size);
            (pid, data[section + off..section + end].to_vec())
        })
        .collect();
    Some((section, props))
}

fn decode_value(raw: &[u8]) -> Option<String> {
    let vt = u32_at(raw, 0)?;
    let len = u32_at(raw, 4)? as usize;
    match vt {
        VT_LPWSTR => {
            let bytes = raw.get(8..8 + len.checked_mul(2)?)?;
            let units: Vec<u16> = bytes
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .take_while(|u| *u != 0)
                .collect();
            String::from_utf16(&units).ok()
        }
        VT_LPSTR => {
            let bytes = raw.get(8..8 + len)?;
            let s = bytes.split(|b| *b == 0).next()?;
            Some(String::from_utf8_lossy(s).into_owned())
        }
        _ => None,
    }
}

fn read_property_set(data: &[u8]) -> DocSummary {
    let Some((_, props)) = parse_first_section(data) else {
        return DocSummary::default();
    };
    let get = |pid: u32| {
        props
            .iter()
            .find(|(p, _)| *p == pid)
            .and_then(|(_, raw)| decode_value(raw))
            .unwrap_or_default()
    };
    DocSummary {
        title: get(PID_TITLE),
        subject: get(PID_SUBJECT),
        author: get(PID_AUTHOR),
        date: get(PID_DATE_STR),
        keywords: get(PID_KEYWORDS),
        comments: get(PID_COMMENTS),
    }
}

fn encode_lpwstr(value: &str) -> Vec<u8> {
    let units: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
    let mut out = Vec::with_capacity(8 + units.len() * 2 + 2);
    out.extend_from_slice(&VT_LPWSTR.to_le_bytes());
    out.extend_from_slice(&(units.len() as u32).to_le_bytes());
    for u in units {
        out.extend_from_slice(&u.to_le_bytes());
    }
    while out.len() % 4 != 0 {
        out.push(0);
    }
    out
}

fn build_section(props: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let header = 8 + props.len() * 8;
    let mut values = Vec::new();
    let mut index = Vec::with_capacity(props.len());
    for (pid, raw) in props {
        index.push((*pid, (header + values.len()) as u32));
        values.extend_from_slice(raw);
        while values.len() % 4 != 0 {
            values.push(0);
        }
    }
    let size = header + values.len();
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(size as u32).to_le_bytes());
    out.extend_from_slice(&(props.len() as u32).to_le_bytes());
    for (pid, off) in index {
        out.extend_from_slice(&pid.to_le_bytes());
        out.extend_from_slice(&off.to_le_bytes());
    }
    out.extend_from_slice(&values);
    out
}

/// 요약 문자열 속성을 고친 새 스트림. 원본이 없거나 읽을 수 없으면 새로 만든다.
pub fn patch_property_set(original: Option<&[u8]>, summary: &DocSummary) -> Vec<u8> {
    let parsed = original.and_then(|data| {
        let (section, props) = parse_first_section(data)?;
        let num_sets = u32_at(data, 24)? as usize;
        Some((data, section, props, num_sets))
    });
    let (mut head, mut props, rest_sets) = match parsed {
        Some((data, section, props, num_sets)) if num_sets >= 1 && section >= 48 => {
            // 머리(바이트 순서·버전·시스템·CLSID·집합 수·FMTID/오프셋 목록)는 그대로 두고
            // 둘째 이후 집합의 원문은 뒤에 다시 붙인다.
            let header_len = 28 + num_sets * 20;
            if section < header_len {
                (None, Vec::new(), Vec::new())
            } else {
                let size = u32_at(data, section).unwrap_or(0) as usize;
                let mut rest = Vec::new();
                for i in 1..num_sets {
                    let fmt = data[28 + i * 20..44 + i * 20].to_vec();
                    let off = u32_at(data, 44 + i * 20).unwrap_or(0) as usize;
                    let sz = u32_at(data, off).unwrap_or(0) as usize;
                    if off > 0 && off + sz <= data.len() && off != section {
                        rest.push((fmt, data[off..off + sz].to_vec()));
                    }
                }
                let _ = size;
                (Some(data[..header_len].to_vec()), props, rest)
            }
        }
        _ => (None, Vec::new(), Vec::new()),
    };

    for (pid, value) in summary.fields() {
        let raw = encode_lpwstr(value);
        if let Some(slot) = props.iter_mut().find(|(p, _)| *p == pid) {
            slot.1 = raw;
        } else {
            props.push((pid, raw));
        }
    }
    let section = build_section(&props);

    let num_sets = 1 + rest_sets.len();
    let mut out = match head.take() {
        Some(h) if h.len() == 28 + num_sets * 20 => h,
        _ => {
            let mut h = Vec::with_capacity(48);
            h.extend_from_slice(&[0xFE, 0xFF, 0x00, 0x00]);
            h.extend_from_slice(&[0x05, 0x01, 0x02, 0x00]);
            h.extend_from_slice(&HWP_SUMMARY_FMTID);
            h.extend_from_slice(&1u32.to_le_bytes());
            h.extend_from_slice(&HWP_SUMMARY_FMTID);
            h.extend_from_slice(&0u32.to_le_bytes());
            h
        }
    };
    let header_len = out.len();
    // 첫 집합 오프셋
    out[44..48].copy_from_slice(&(header_len as u32).to_le_bytes());
    out.extend_from_slice(&section);
    for (i, (fmt, bytes)) in rest_sets.iter().enumerate() {
        while out.len() % 4 != 0 {
            out.push(0);
        }
        let off = out.len() as u32;
        let base = 28 + (i + 1) * 20;
        out[base..base + 16].copy_from_slice(fmt);
        out[base + 16..base + 20].copy_from_slice(&off.to_le_bytes());
        out.extend_from_slice(bytes);
    }
    out
}

// ─── HWPX content.hpf metadata ──────────────────────────────────────

fn hpf_key(name: &str) -> Option<usize> {
    // DocSummary::fields 순서와 같은 번호
    match name {
        "title" => Some(0),
        "subject" => Some(1),
        "creator" => Some(2),
        "date" => Some(3),
        "keyword" => Some(4),
        "description" => Some(5),
        _ => None,
    }
}

use crate::parser::hwpx::utils::{attr_str, local_name as local};

fn meta_name(e: &BytesStart) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| local(a.key.as_ref()) == b"name")
        .map(|a| attr_str(&a))
}

/// metadata 요소 하나가 요약 항목이면 그 번호.
fn summary_slot(e: &BytesStart) -> Option<usize> {
    let name = e.name();
    match local(name.as_ref()) {
        b"title" => Some(0),
        b"meta" => meta_name(e)
            .as_deref()
            .and_then(hpf_key)
            .filter(|i| *i != 0),
        _ => None,
    }
}

fn read_hpf_metadata(hpf: &str) -> Option<DocSummary> {
    let open = hpf.find("<opf:metadata")?;
    let mut reader = Reader::from_str(&hpf[open..]);
    let mut vals: [String; 6] = Default::default();
    let mut current: Option<usize> = None;
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => current = summary_slot(&e),
            Ok(Event::Empty(_)) => current = None,
            Ok(Event::Text(t)) => {
                if let Some(i) = current {
                    vals[i].push_str(t.as_ref());
                }
            }
            Ok(Event::CData(t)) => {
                if let Some(i) = current {
                    vals[i].push_str(t.as_ref());
                }
            }
            Ok(Event::GeneralRef(r)) => {
                if let Some(i) = current {
                    vals[i].push_str(&crate::parser::hwpx::section::decode_xml_general_ref(&r));
                }
            }
            Ok(Event::End(e)) => {
                if local(e.name().as_ref()) == b"metadata" {
                    break;
                }
                current = None;
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let [title, subject, author, date, keywords, comments] = vals;
    Some(DocSummary {
        title,
        subject,
        author,
        date,
        keywords,
        comments,
    })
}

fn write_item<W: std::io::Write>(w: &mut Writer<W>, slot: usize, value: &str) {
    let (tag, name) = match slot {
        0 => ("opf:title", None),
        1 => ("opf:meta", Some("subject")),
        2 => ("opf:meta", Some("creator")),
        3 => ("opf:meta", Some("date")),
        4 => ("opf:meta", Some("keyword")),
        _ => ("opf:meta", Some("description")),
    };
    let mut start = BytesStart::new(tag);
    if let Some(n) = name {
        start.push_attribute(("name", n));
        start.push_attribute(("content", "text"));
    }
    if value.is_empty() {
        let _ = w.write_event(Event::Empty(start));
    } else {
        let _ = w.write_event(Event::Start(start));
        let _ = w.write_event(Event::Text(BytesText::new(value)));
        let _ = w.write_event(Event::End(BytesEnd::new(tag)));
    }
}

/// 새 metadata 블록(원본이 없을 때) — 한컴 순서를 따른다.
fn fresh_metadata(summary: &DocSummary) -> String {
    let mut w = Writer::new(Vec::new());
    let _ = w.write_event(Event::Start(BytesStart::new("opf:metadata")));
    let v = summary.fields();
    write_item(&mut w, 0, v[0].1);
    let _ = w.write_event(Event::Start(BytesStart::new("opf:language")));
    let _ = w.write_event(Event::Text(BytesText::new("ko")));
    let _ = w.write_event(Event::End(BytesEnd::new("opf:language")));
    write_item(&mut w, 2, v[2].1);
    write_item(&mut w, 1, v[1].1);
    write_item(&mut w, 5, v[5].1);
    write_item(&mut w, 3, v[3].1);
    write_item(&mut w, 4, v[4].1);
    let _ = w.write_event(Event::End(BytesEnd::new("opf:metadata")));
    String::from_utf8(w.into_inner()).unwrap_or_default()
}

/// metadata 블록의 요약 항목만 고친다. 나머지 요소는 원문 그대로 다시 쓴다.
fn patch_metadata_block(block: &str, summary: &DocSummary) -> String {
    let values = summary.fields();
    let mut seen = [false; 6];
    let mut reader = Reader::from_str(block);
    let mut w = Writer::new(Vec::new());
    let mut skip_until_end: Option<Vec<u8>> = None;
    loop {
        let ev = match reader.read_event() {
            Ok(Event::Eof) | Err(_) => break,
            Ok(ev) => ev,
        };
        if let Some(name) = &skip_until_end {
            if let Event::End(e) = &ev {
                if local(e.name().as_ref()) == name.as_slice() {
                    skip_until_end = None;
                }
            }
            continue;
        }
        match &ev {
            Event::Start(e) | Event::Empty(e) => {
                if let Some(slot) = summary_slot(e) {
                    if !seen[slot] {
                        seen[slot] = true;
                        write_item(&mut w, slot, values[slot].1);
                    }
                    if matches!(ev, Event::Start(_)) {
                        skip_until_end = Some(local(e.name().as_ref()).to_vec());
                    }
                    continue;
                }
            }
            Event::End(e) if local(e.name().as_ref()) == b"metadata" => {
                for (slot, done) in seen.iter().enumerate() {
                    if !done {
                        write_item(&mut w, slot, values[slot].1);
                    }
                }
            }
            _ => {}
        }
        let _ = w.write_event(ev);
    }
    String::from_utf8(w.into_inner()).unwrap_or_else(|_| fresh_metadata(summary))
}

/// content.hpf 의 metadata 를 고친 문서 전체. 원본이 없으면 metadata 만 담은 최소 문서.
pub fn patch_hpf(original: Option<&str>, summary: &DocSummary) -> String {
    if let Some(src) = original {
        if let Some(open) = src.find("<opf:metadata") {
            let rest = &src[open..];
            let block_len = if let Some(close) = rest.find("</opf:metadata>") {
                Some(close + "</opf:metadata>".len())
            } else if rest.starts_with("<opf:metadata/>") {
                Some("<opf:metadata/>".len())
            } else {
                None
            };
            if let Some(len) = block_len {
                let block = &rest[..len];
                let patched = if block == "<opf:metadata/>" {
                    fresh_metadata(summary)
                } else {
                    patch_metadata_block(block, summary)
                };
                return format!("{}{}{}", &src[..open], patched, &rest[len..]);
            }
        }
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/">{}</opf:package>"#,
        fresh_metadata(summary)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> DocSummary {
        DocSummary {
            title: "건지셨고 또 건지시리라".into(),
            subject: "송년 주일".into(),
            author: "미소 & <목사>".into(),
            date: "2026년 12월 7일 월요일 오전 10:10:54".into(),
            keywords: "고후 1:8-11".into(),
            comments: "설명\n둘째 줄".into(),
        }
    }

    #[test]
    fn property_set_round_trip_from_scratch() {
        let bytes = patch_property_set(None, &sample());
        assert_eq!(&bytes[..2], &[0xFE, 0xFF]);
        assert_eq!(read_property_set(&bytes), sample());
        // 기존 파서(마지막 저장 제품 읽기)와 같은 방식으로도 읽힌다.
        let (_, props) = parse_first_section(&bytes).unwrap();
        assert_eq!(props.len(), 6);
    }

    #[test]
    fn property_set_keeps_other_properties() {
        // 다른 속성(REVNUMBER 문자열, 쪽 수 I4)이 있는 원본
        let mut props = vec![
            (PID_TITLE, encode_lpwstr("옛 제목")),
            (0x09, encode_lpwstr("13, 0, 0, 1234")),
            (0x0E, {
                let mut v = 3u32.to_le_bytes().to_vec();
                v.extend_from_slice(&7u32.to_le_bytes());
                v
            }),
        ];
        let section = build_section(&props);
        let mut original = Vec::new();
        original.extend_from_slice(&[0xFE, 0xFF, 0, 0, 5, 1, 2, 0]);
        original.extend_from_slice(&HWP_SUMMARY_FMTID);
        original.extend_from_slice(&1u32.to_le_bytes());
        original.extend_from_slice(&HWP_SUMMARY_FMTID);
        original.extend_from_slice(&48u32.to_le_bytes());
        original.extend_from_slice(&section);

        let out = patch_property_set(Some(&original), &sample());
        assert_eq!(read_property_set(&out), sample());
        let (_, got) = parse_first_section(&out).unwrap();
        props[0].1 = encode_lpwstr(&sample().title);
        assert_eq!(got.iter().find(|(p, _)| *p == 0x09).unwrap().1, props[1].1);
        assert_eq!(got.iter().find(|(p, _)| *p == 0x0E).unwrap().1, props[2].1);
        // 원래 순서 유지 + 새 항목은 뒤에
        assert_eq!(got[0].0, PID_TITLE);
        assert_eq!(got[1].0, 0x09);
    }

    #[test]
    fn hpf_patch_keeps_other_meta_and_escapes() {
        let src = r#"<?xml version="1.0"?><opf:package xmlns:opf="x"><opf:metadata><opf:title/><opf:language>ko</opf:language><opf:meta name="creator" content="text">옛 사람</opf:meta><opf:meta name="subject" content="text"/><opf:meta name="description" content="text"/><opf:meta name="lastsaveby" content="text">stevek</opf:meta><opf:meta name="CreatedDate" content="text">2026-10-20T15:30:21Z</opf:meta><opf:meta name="date" content="text">옛 날짜</opf:meta><opf:meta name="keyword" content="text"/></opf:metadata><opf:manifest/></opf:package>"#;
        let out = patch_hpf(Some(src), &sample());
        assert!(out.contains(r#"<opf:meta name="lastsaveby" content="text">stevek</opf:meta>"#));
        assert!(out.contains(
            r#"<opf:meta name="CreatedDate" content="text">2026-10-20T15:30:21Z</opf:meta>"#
        ));
        assert!(out.contains("<opf:manifest/>"));
        assert!(!out.contains("옛 사람"));
        assert!(out.contains("&amp;"));
        assert_eq!(read_hpf_metadata(&out).unwrap(), sample());
        // 빈 값으로 되돌리기
        let cleared = patch_hpf(Some(&out), &DocSummary::default());
        assert_eq!(read_hpf_metadata(&cleared).unwrap(), DocSummary::default());
        assert!(cleared.contains("stevek"));
    }

    #[test]
    fn hpf_fresh_when_missing() {
        let out = patch_hpf(None, &sample());
        assert_eq!(read_hpf_metadata(&out).unwrap(), sample());
        assert!(out.contains("<opf:language>ko</opf:language>"));
    }

    #[test]
    fn write_and_read_document() {
        let mut doc = Document::default();
        write(&mut doc, &sample());
        assert_eq!(read(&doc), sample());
        // HWP 쪽만 봐도 같다
        doc.hwpx_aux_entries.clear();
        assert_eq!(read(&doc), sample());
    }

    /// 실문서 왕복: HWP 를 열어 요약을 고치고 HWP·HWPX 로 저장한 뒤 다시 연다.
    #[test]
    fn real_document_round_trip_hwp_and_hwpx() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/samples/2010-01-06.hwp");
        let data = std::fs::read(path).expect("sample");
        let mut doc = crate::parser::parse_document(&data).expect("parse");
        let before = find_stream(&doc).expect("원본 요약 스트림").to_vec();
        let (_, orig_props) = parse_first_section(&before).unwrap();
        write(&mut doc, &sample());

        let hwp = crate::serializer::serialize_document(&doc).expect("hwp");
        let back = crate::parser::parse_document(&hwp).expect("reparse hwp");
        assert_eq!(read(&back), sample());
        // 고치지 않은 속성(생성·수정 시각, 쪽 수 등)은 원문 그대로
        let (_, props) = parse_first_section(find_stream(&back).unwrap()).unwrap();
        for (pid, raw) in &orig_props {
            if ![
                PID_TITLE,
                PID_SUBJECT,
                PID_AUTHOR,
                PID_KEYWORDS,
                PID_COMMENTS,
                PID_DATE_STR,
            ]
            .contains(pid)
            {
                // 값 뒤 4바이트 맞춤 채움만 다를 수 있다
                let got = &props.iter().find(|(p, _)| p == pid).unwrap().1;
                assert!(
                    got.starts_with(raw) && got[raw.len()..].iter().all(|b| *b == 0),
                    "pid {pid:#x}"
                );
            }
        }
        // 마지막 저장 제품 읽기도 그대로 된다
        assert_eq!(
            crate::parser::hwp_summary::last_saved_with(&back.extra_streams).is_some(),
            crate::parser::hwp_summary::last_saved_with(&doc.extra_streams).is_some()
        );

        let hwpx = crate::serializer::hwpx::serialize_hwpx(&doc).expect("hwpx");
        let back = crate::parser::parse_document(&hwpx).expect("reparse hwpx");
        assert_eq!(read(&back), sample());
    }
}
