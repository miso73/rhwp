//! 관계형: 본문에 새로 넣은 그림(기본 배치 = 종이 기준 어울림)이 넣자마자 뒤 문단 줄을 그림 옆으로
//! 깎는지, 속성에서 어울림 그대로 확인해도 같은 띠를 유지하는지, 지우면 다시 전폭이 되는지 본다.
//! 주석 갱신: 2026-12-13T09:40:00+09:00 (Asia/Seoul).
//! 시각 측정: 미실시 — 편집 경로의 저장 줄(column_start·segment_width) 관계만 본다. 독립 한컴
//! Print PDF 대조와 Native/fresh WASM Visual Sweep 은 하지 않았다.
//!
//! 배경(iPad 실기 2026-12-13, 0.9.2-ipadfix34): 입력 → 그림으로 문단 사이에 그림을 넣으면 개체
//! 속성은 「어울림」인데 뒤 문단 글이 그림 밑으로 겹쳐 흘렀다. 삽입은 띠를 본문 줄에 투영하지 않았고,
//! 속성 확인도 위치·크기가 바뀔 때만 투영했다.

#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::model::control::Control;

const GROUP: &str = "가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허 고노도로모보소오조초코토포호 구누두루무부수우주추쿠투푸후 그느드르므브스으즈츠크트프흐 기니디리미비시이지치키티피히 ";
const BODY_WIDTH: i32 = 42520;

/// 긴 문단(0) · 빈 문단(1) · 긴 문단(2, 3). 빈 문단 1 자리에 종이 기준으로 그림을 넣는다
/// (Studio 의 그림 넣기 클릭과 같은 호출: 용지 원점 기준 가로·세로 오프셋).
fn doc_with_inserted_picture() -> DocumentCore {
    let jpg = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("rhwp-studio/public/samples/images/moogung.jpg"),
    )
    .expect("jpg");
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    for i in 0..3 {
        core.split_paragraph_native(0, i, 0, None).expect("split");
    }
    for p in [0usize, 2, 3] {
        core.insert_text_native(0, p, 0, &GROUP.repeat(3))
            .expect("text");
    }
    let host_top = core.document().sections[0].paragraphs[1].line_segs[0].vertical_pos;
    let page = &core.document().sections[0].section_def.page_def;
    let body_top = (page.margin_top + page.margin_header) as i32;
    let body_left = page.margin_left as i32;
    core.insert_picture_native(
        0,
        1,
        0,
        &[],
        &jpg,
        21600,
        11600,
        1000,
        523,
        "jpg",
        "그림",
        Some(body_left + 300),
        Some(body_top + host_top),
    )
    .expect("insert");
    core
}

fn carved_rows(core: &DocumentCore, para: usize) -> Vec<(i32, i32)> {
    core.document().sections[0].paragraphs[para]
        .line_segs
        .iter()
        .map(|s| (s.column_start, s.segment_width))
        .filter(|&(cs, sw)| cs != 0 || sw != BODY_WIDTH)
        .collect()
}

fn picture_index(core: &DocumentCore) -> usize {
    core.document().sections[0].paragraphs[1]
        .controls
        .iter()
        .position(|c| matches!(c, Control::Picture(_)))
        .expect("그림")
}

#[test]
fn inserted_picture_is_square_and_wraps_following_text_at_once() {
    let core = doc_with_inserted_picture();
    let idx = picture_index(&core);
    let Control::Picture(pic) = &core.document().sections[0].paragraphs[1].controls[idx] else {
        unreachable!()
    };
    assert_eq!(pic.common.text_wrap, rhwp::model::shape::TextWrap::Square);
    let rows = carved_rows(&core, 2);
    assert!(
        !rows.is_empty(),
        "넣자마자 뒤 문단 2 가 그림 옆으로 깎여야 한다: {:?}",
        core.document().sections[0].paragraphs[2].line_segs
    );
    // 그림(왼쪽)을 비켜 오른쪽으로 흐른다: 깎인 줄은 모두 왼쪽 끝이 그림 오른쪽보다 뒤다.
    assert!(rows
        .iter()
        .all(|&(cs, sw)| cs >= 21600 && cs + sw <= BODY_WIDTH + 1));
    // 그림 아래로 내려가면 다시 전폭이다(문단 3 의 끝 줄).
    let last = core.document().sections[0].paragraphs[3]
        .line_segs
        .last()
        .unwrap();
    assert_eq!((last.column_start, last.segment_width), (0, BODY_WIDTH));
}

#[test]
fn confirming_square_keeps_the_same_band() {
    let mut core = doc_with_inserted_picture();
    let before: Vec<_> = (1..=3).map(|p| carved_rows(&core, p)).collect();
    let idx = picture_index(&core);
    core.set_picture_properties_native(0, 1, idx, r#"{"textWrap":"Square"}"#)
        .expect("confirm");
    let after: Vec<_> = (1..=3).map(|p| carved_rows(&core, p)).collect();
    assert_eq!(before, after, "어울림 그대로 확인하면 띠가 그대로여야 한다");
}

#[test]
fn deleting_inserted_picture_restores_full_width() {
    let mut core = doc_with_inserted_picture();
    let idx = picture_index(&core);
    core.delete_picture_control_native(0, 1, idx)
        .expect("delete");
    for para in 0..4 {
        let rows = carved_rows(&core, para);
        assert!(
            rows.is_empty(),
            "삭제 뒤 문단 {para} 에 깎인 줄이 남았다: {rows:?}"
        );
    }
}

#[test]
fn moving_inserted_picture_sideways_keeps_band_on_host() {
    // 한 번 투영한 띠를 다시 투영해도(위치 이동) 띠는 host 에서 시작해야 한다.
    let mut core = doc_with_inserted_picture();
    let idx = picture_index(&core);
    let Control::Picture(pic) = &core.document().sections[0].paragraphs[1].controls[idx] else {
        unreachable!()
    };
    let x0 = pic.common.horizontal_offset;
    // 두 번 옮긴다 — 두 번째는 이미 rhwp 가 낸 줄을 가진 host 에 띠를 다시 투영한다.
    for x in [x0 + 500, x0 + 1000] {
        core.set_picture_properties_native(0, 1, idx, &format!(r#"{{"horzOffset":{x}}}"#))
            .expect("move");
    }
    assert!(
        !carved_rows(&core, 1).is_empty(),
        "옆으로 옮긴 뒤에도 host 줄이 깎여야 한다(띠가 아래로 밀리지 않음)"
    );
    let shifted = carved_rows(&core, 2);
    assert!(!shifted.is_empty() && shifted.iter().all(|&(cs, _)| cs >= 22600));
    assert!(
        carved_rows(&core, 3).is_empty(),
        "띠가 아래 문단 3 까지 밀려 내려가면 안 된다"
    );
}
