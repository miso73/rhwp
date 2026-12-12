//! 관계형: 어울림 개체가 사라지면(삭제, 또는 자리 차지·글 앞으로·글 뒤로로 전환) 그 띠가 깎아 둔
//! 뒤 문단들의 저장 줄이 전폭으로 돌아오는지 검사한다.
//! 주석 갱신: 2026-12-13T08:10:00+09:00 (Asia/Seoul).
//! 시각 측정: 미실시 — 편집 경로의 저장 줄(column_start·segment_width) 관계만 본다. 독립 한컴
//! Print PDF 대조와 Native/fresh WASM Visual Sweep 은 하지 않았다.
//!
//! 배경(iPad 실기 2026-12-13, 0.9.2-ipadfix33): 빈 문단에 그림을 넣어 어울림으로 두면 아래 문단들이
//! 그림 오른쪽으로 좁게 흐른다. 그림을 지워도 그 문단들은 좁은 채 왼쪽이 비어 남았다 — 삭제는
//! 그림이 붙은 문단(host)만 다시 짰고, 띠가 깎아 둔 뒤 문단은 그대로 두었다. fix32 의 배치 전환도
//! host 만 다시 짜서 같은 구멍이 있었다.

#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::model::control::Control;

const GROUP: &str = "가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허 고노도로모보소오조초코토포호 구누두루무부수우주추쿠투푸후 그느드르므브스으즈츠크트프흐 기니디리미비시이지치키티피히 ";
const BODY_WIDTH: i32 = 42520;

/// 빈 host 문단(0)에 왼쪽 어울림 그림, 뒤에 긴 문단 셋(1..=3)과 짧은 문단(4).
fn doc_with_left_square_picture() -> (DocumentCore, usize) {
    let long = GROUP.repeat(2);
    let jpg = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("rhwp-studio/public/samples/images/moogung.jpg"),
    )
    .expect("jpg");
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    for i in 0..4 {
        core.split_paragraph_native(0, i, 0, None).expect("split");
    }
    for p in 1..=3 {
        core.insert_text_native(0, p, 0, &long).expect("text");
    }
    core.insert_text_native(0, 4, 0, "끝 문단").expect("text");
    let pic = core
        .insert_picture_native(
            0,
            0,
            0,
            &[],
            &jpg,
            14000,
            14000,
            1000,
            523,
            "jpg",
            "그림",
            None,
            None,
        )
        .expect("picture");
    let at = pic.find("\"controlIdx\":").expect("controlIdx") + 13;
    let idx: usize = pic[at..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .parse()
        .expect("idx");
    core.set_picture_properties_native(
        0,
        0,
        idx,
        r#"{"treatAsChar":false,"textWrap":"Square","horzRelTo":"Column","vertRelTo":"Para","horzAlign":"Left","vertAlign":"Top","horzOffset":0,"vertOffset":0}"#,
    )
    .expect("square picture");
    (core, idx)
}

fn narrowed_rows(core: &DocumentCore, para: usize) -> Vec<(i32, i32)> {
    core.document().sections[0].paragraphs[para]
        .line_segs
        .iter()
        .map(|s| (s.column_start, s.segment_width))
        .filter(|&(cs, sw)| cs != 0 || sw != BODY_WIDTH)
        .collect()
}

fn assert_all_full_width(core: &DocumentCore, what: &str) {
    for para in 0..core.document().sections[0].paragraphs.len() {
        let rows = narrowed_rows(core, para);
        assert!(
            rows.is_empty(),
            "{what}: 문단 {para} 에 깎인 줄이 남았다: {rows:?}"
        );
    }
}

fn assert_flow_is_stacked(core: &DocumentCore, what: &str) {
    // 줄의 세로 위치가 문단 순서대로 겹치지 않고 내려가야 한다(빈 띠 높이가 남지 않음).
    let mut prev_bottom = i32::MIN;
    for (p, para) in core.document().sections[0].paragraphs.iter().enumerate() {
        for seg in &para.line_segs {
            assert!(
                seg.vertical_pos >= prev_bottom,
                "{what}: 문단 {p} 줄이 앞 줄과 겹친다 ({} < {prev_bottom})",
                seg.vertical_pos
            );
            prev_bottom = seg.vertical_pos + seg.line_height;
        }
    }
}

fn picture_index(core: &DocumentCore) -> usize {
    core.document().sections[0].paragraphs[0]
        .controls
        .iter()
        .position(|c| matches!(c, Control::Picture(_)))
        .expect("그림")
}

#[test]
fn square_picture_narrows_following_paragraphs() {
    let (core, _) = doc_with_left_square_picture();
    assert!(
        !narrowed_rows(&core, 1).is_empty(),
        "전제: 어울림 그림이 뒤 문단 1 을 깎는다: {:?}",
        core.document().sections[0].paragraphs[1].line_segs
    );
}

#[test]
fn deleting_square_picture_restores_following_paragraphs() {
    let (mut core, _) = doc_with_left_square_picture();
    let idx = picture_index(&core);
    core.delete_picture_control_native(0, 0, idx)
        .expect("delete");
    assert_all_full_width(&core, "그림 삭제 뒤");
    assert_flow_is_stacked(&core, "그림 삭제 뒤");
    let reopened =
        DocumentCore::from_bytes(&core.export_hwp_native().expect("hwp")).expect("reopen");
    assert_all_full_width(&reopened, "그림 삭제 뒤 HWP 다시 열기");
}

#[test]
fn square_picture_to_non_wrapping_layout_restores_following_paragraphs() {
    for wrap in ["InFrontOfText", "BehindText", "TopAndBottom"] {
        let (mut core, _) = doc_with_left_square_picture();
        let idx = picture_index(&core);
        core.set_picture_properties_native(0, 0, idx, &format!(r#"{{"textWrap":"{wrap}"}}"#))
            .expect("wrap change");
        for para in 1..=4 {
            let rows = narrowed_rows(&core, para);
            assert!(
                rows.is_empty(),
                "어울림 → {wrap}: 뒤 문단 {para} 에 깎인 줄이 남았다: {rows:?}"
            );
        }
    }
}

#[test]
fn undo_like_reinsert_square_again_narrows() {
    // 지운 뒤 다시 넣어 어울림으로 두면 다시 깎여야 한다(되돌림이 띠를 영구히 없애지 않음).
    let (mut core, _) = doc_with_left_square_picture();
    let idx = picture_index(&core);
    core.set_picture_properties_native(0, 0, idx, r#"{"textWrap":"InFrontOfText"}"#)
        .expect("front");
    core.set_picture_properties_native(0, 0, idx, r#"{"textWrap":"Square"}"#)
        .expect("square again");
    assert!(
        !narrowed_rows(&core, 1).is_empty(),
        "다시 어울림: 뒤 문단 1 이 깎여야 한다"
    );
}

/// 빈 host(0) 에 높은 어울림 글상자(용지 기준), 뒤에 긴 문단 셋.
fn doc_with_tall_square_box() -> DocumentCore {
    let long = GROUP.repeat(2);
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    for i in 0..3 {
        core.split_paragraph_native(0, i, 0, None).expect("split");
    }
    for p in 1..=3 {
        core.insert_text_native(0, p, 0, &long).expect("text");
    }
    core.create_shape_control_native(
        0,
        0,
        0,
        14000,
        16000,
        8504,
        5669,
        false,
        "Square",
        "textbox",
        false,
        false,
        &[],
    )
    .expect("square textbox");
    core
}

fn shape_index(core: &DocumentCore) -> usize {
    core.document().sections[0].paragraphs[0]
        .controls
        .iter()
        .position(|c| matches!(c, Control::Shape(_)))
        .expect("도형")
}

#[test]
fn deleting_tall_square_box_restores_following_paragraphs() {
    let mut core = doc_with_tall_square_box();
    let carved_before: usize = (1..=3).map(|p| narrowed_rows(&core, p).len()).sum();
    assert!(carved_before > 0, "전제: 높은 글상자가 뒤 문단을 깎는다");
    let idx = shape_index(&core);
    core.delete_shape_control_native(0, 0, idx).expect("delete");
    assert_all_full_width(&core, "글상자 삭제 뒤");
    assert_flow_is_stacked(&core, "글상자 삭제 뒤");
}

#[test]
fn tall_square_box_to_in_front_restores_following_paragraphs() {
    let mut core = doc_with_tall_square_box();
    let idx = shape_index(&core);
    core.set_shape_properties_native(0, 0, idx, r#"{"textWrap":"InFrontOfText"}"#)
        .expect("front");
    for para in 1..=3 {
        let rows = narrowed_rows(&core, para);
        assert!(
            rows.is_empty(),
            "글상자 → 글 앞으로: 뒤 문단 {para} 에 깎인 줄이 남았다: {rows:?}"
        );
    }
}
