//! 관계형: 어울림 그림 띠가 문단 위·아래 간격이 있는 문서와, 아래쪽에 다른 어울림 그림이 있는 문서에서도
//! 뒤 문단 줄을 그림 옆으로 깎는지(띠를 통째로 버리지 않는지) 본다.
//! 주석 갱신: 2026-12-13T17:10:00+09:00 (Asia/Seoul).
//! 시각 측정: 미실시 — 편집 경로의 저장 줄(column_start·segment_width·vertical_pos) 관계만 본다.
//! 독립 한컴 Print PDF 대조와 Native/fresh WASM Visual Sweep 은 하지 않았다.
//!
//! 배경(iPad 실기 2026-12-13, 0.9.2-ipadfix36): 설교 원고에 그림을 넣고 어울림을 골라도(두 손가락
//! 메뉴·개체 속성 모두) 글이 그림 밑에 겹쳤다. 띠 계산이 문단 간격이 있거나, 띠 안 뒤 문단에 다른
//! 어울림 개체가 있으면 띠 전체를 포기했다.

#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::model::control::Control;

const GROUP: &str = "가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허 고노도로모보소오조초코토포호 구누두루무부수우주추쿠투푸후 그느드르므브스으즈츠크트프흐 기니디리미비시이지치키티피히 ";
const BODY_WIDTH: i32 = 42520;

fn jpg() -> Vec<u8> {
    std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("rhwp-studio/public/samples/images/moogung.jpg"),
    )
    .expect("jpg")
}

/// 긴 문단(0) · 빈 문단(1) · 긴 문단(2..=5).
fn base_doc(spacing_after: Option<i32>) -> DocumentCore {
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    for i in 0..5 {
        core.split_paragraph_native(0, i, 0, None).expect("split");
    }
    for p in [0usize, 2, 3, 4, 5] {
        core.insert_text_native(0, p, 0, &GROUP.repeat(2))
            .expect("text");
    }
    if let Some(after) = spacing_after {
        for p in 0..6 {
            core.apply_para_format_native(0, p, &format!(r#"{{"spacingAfter":{after}}}"#))
                .expect("spacing");
        }
    }
    core
}

/// 문단 `para` 첫 줄 높이에 왼쪽 정렬로 그림을 넣는다(Studio 의 그림 넣기 클릭과 같은 호출).
fn insert_at(core: &mut DocumentCore, para: usize, height: u32) -> usize {
    let top = core.document().sections[0].paragraphs[para].line_segs[0].vertical_pos;
    let page = &core.document().sections[0].section_def.page_def;
    let body_top = (page.margin_top + page.margin_header) as i32;
    let body_left = page.margin_left as i32;
    let r = core
        .insert_picture_native(
            0,
            para,
            0,
            &[],
            &jpg(),
            21600,
            height,
            1000,
            523,
            "jpg",
            "그림",
            Some(body_left + 300),
            Some(body_top + top),
        )
        .expect("insert");
    let at = r.find("\"controlIdx\":").expect("controlIdx") + 13;
    r[at..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .unwrap()
}

fn carved_rows(core: &DocumentCore, para: usize) -> Vec<(i32, i32)> {
    core.document().sections[0].paragraphs[para]
        .line_segs
        .iter()
        .map(|s| (s.column_start, s.segment_width))
        .filter(|&(cs, sw)| cs != 0 || sw != BODY_WIDTH)
        .collect()
}

fn assert_flow_is_stacked(core: &DocumentCore) {
    let mut prev_bottom = i32::MIN;
    for (p, para) in core.document().sections[0].paragraphs.iter().enumerate() {
        for seg in &para.line_segs {
            assert!(
                seg.vertical_pos >= prev_bottom,
                "문단 {p} 줄이 앞 줄과 겹친다"
            );
            prev_bottom = seg.vertical_pos + seg.line_height;
        }
    }
}

#[test]
fn square_picture_wraps_text_in_document_with_paragraph_spacing() {
    let mut core = base_doc(Some(1200));
    insert_at(&mut core, 1, 11600);
    let rows = carved_rows(&core, 2);
    assert!(
        !rows.is_empty() && rows.iter().all(|&(cs, _)| cs >= 21600),
        "문단 간격이 있어도 뒤 문단 2 가 그림 옆으로 깎여야 한다: {:?}",
        core.document().sections[0].paragraphs[2].line_segs
    );
    assert_flow_is_stacked(&core);
    // 띠 줄 사이에도 문단 간격이 남는다: 문단 2 첫 줄은 문단 1 끝 + 간격 이상 아래.
    let p1 = core.document().sections[0].paragraphs[1]
        .line_segs
        .last()
        .unwrap();
    let p2 = &core.document().sections[0].paragraphs[2].line_segs[0];
    assert!(p2.vertical_pos >= p1.vertical_pos + p1.line_height + 1200 - 4);
}

#[test]
fn confirming_square_in_spaced_document_wraps_text() {
    let mut core = base_doc(Some(1200));
    let idx = insert_at(&mut core, 1, 11600);
    core.set_picture_properties_native(0, 1, idx, r#"{"textWrap":"Square"}"#)
        .expect("confirm");
    assert!(
        !carved_rows(&core, 2).is_empty(),
        "어울림 확인 뒤 문단 2 가 깎여야 한다"
    );
}

#[test]
fn square_picture_wraps_even_with_another_square_picture_below() {
    let mut core = base_doc(None);
    // 아래쪽(문단 4)에 먼저 어울림 그림 하나.
    insert_at(&mut core, 4, 6000);
    assert!(core.document().sections[0].paragraphs[4]
        .controls
        .iter()
        .any(|c| matches!(c, Control::Picture(_))));
    // 위쪽 빈 문단 1 에 높은 그림 — 띠가 문단 4 까지 닿는다.
    insert_at(&mut core, 1, 34000);
    let rows = carved_rows(&core, 2);
    assert!(
        !rows.is_empty() && rows.iter().all(|&(cs, _)| cs >= 21600),
        "아래에 다른 어울림 그림이 있어도 문단 2 가 새 그림 옆으로 깎여야 한다: {:?}",
        core.document().sections[0].paragraphs[2].line_segs
    );
}
