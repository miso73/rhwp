//! 관계형: 개체 배치 전환 뒤 host 문단 저장 줄이 옆 구멍(어울림 조각)을 남기지 않는지 검사한다.
//! 주석 갱신: 2026-12-09T21:25:00+09:00 (Asia/Seoul).
//! 시각 측정: 미실시 — 이 검사는 편집 경로의 저장 줄(column_start·segment_width) 관계만 본다.
//! 독립 한컴 Print PDF 대조와 Native/fresh WASM Visual Sweep 은 하지 않았다.
//!
//! [iPad fix32] 어울림 개체의 배치를 자리 차지·글 앞으로·글 뒤로로 바꾸면 host 줄이 옛 어울림
//! 구멍을 버리고 전폭으로 다시 짜여야 한다. 다시 어울림으로 돌리면 구멍이 되살아난다.
//!
//! 배경(실기 시험 2026-12-09, GitHub Pages 판 0.9.1-ipadfix31): 사각형을 어울림으로 그린 뒤
//! 글 앞으로·글 뒤로로 바꾸어도 host 문단 줄에 도형 폭만큼 빈 자리가 남았고, 자리 차지는 그
//! 구멍 난 줄을 그대로 도형 아래로 밀었다. fix31 은 글 앞/뒤로 전환만, 그림에만 다시 짰다.
//! 용지 기준 그림의 어울림 → 자리 차지도 같은 구멍이 남았다.
//!
//! 기하는 `issue_8399_square_shape_band.rs` 의 D 변형과 같다(본문 폭 42520, 글상자 60×20mm,
//! 바깥 여백 283, 용지 8504·13000 → 겹친 host 줄이 `cs=17574 sw=24946`). 수정 전 코드에서
//! `shape_leaving_square_wrap_reflows_host_full_width` 는 줄 2–5 가 `(17574, 24946)` 으로 남아
//! 실패하고, 수정 후 통과한다.

#![cfg(not(target_arch = "wasm32"))]

use rhwp::document_core::DocumentCore;
use rhwp::model::control::Control;

const GROUP: &str = "가나다라마바사아자차카타파하 거너더러머버서어저처커터퍼허 고노도로모보소오조초코토포호 구누두루무부수우주추쿠투푸후 그느드르므브스으즈츠크트프흐 기니디리미비시이지치키티피히 ";
const NARROW: (i32, i32) = (17574, 24946);
const FULL: (i32, i32) = (0, 42520);

fn host_with_square_box() -> DocumentCore {
    let host = GROUP.repeat(2);
    let host_chars = host.chars().count();
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    core.insert_text_native(0, 0, 0, &host).expect("text");
    core.split_paragraph_native(0, 0, host_chars, None)
        .expect("split");
    core.insert_text_native(0, 1, 0, "다음 문단")
        .expect("text 2");
    core.create_shape_control_native(
        0,
        0,
        host_chars,
        17008,
        5669,
        8504,
        13000,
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
        .position(|control| matches!(control, Control::Shape(_)))
        .expect("도형")
}

/// host 문단 저장 줄의 `(column_start, segment_width)`.
fn host_spans(core: &DocumentCore) -> Vec<(i32, i32)> {
    core.document().sections[0].paragraphs[0]
        .line_segs
        .iter()
        .map(|seg| (seg.column_start, seg.segment_width))
        .collect()
}

fn reopen_hwp(core: &DocumentCore) -> DocumentCore {
    DocumentCore::from_bytes(&core.export_hwp_native().expect("hwp")).expect("hwp reopen")
}

#[test]
fn square_shape_starts_with_narrow_host_rows() {
    let core = host_with_square_box();
    let spans = host_spans(&core);
    assert!(
        spans.contains(&NARROW) && spans.iter().all(|&span| span == NARROW || span == FULL),
        "전제: 어울림 글상자가 겹친 host 줄을 깎는다: {spans:?}"
    );
}

#[test]
fn shape_leaving_square_wrap_reflows_host_full_width() {
    for wrap in ["InFrontOfText", "BehindText", "TopAndBottom"] {
        let mut core = host_with_square_box();
        let idx = shape_index(&core);
        core.set_shape_properties_native(0, 0, idx, &format!(r#"{{"textWrap":"{wrap}"}}"#))
            .expect("wrap change");
        for (route, doc) in [
            ("편집 직후", None),
            ("HWP 다시 열기", Some(reopen_hwp(&core))),
        ] {
            let spans = host_spans(doc.as_ref().unwrap_or(&core));
            assert!(
                spans.iter().all(|&span| span == FULL),
                "어울림 → {wrap} {route}: host 줄은 모두 전폭이어야 한다: {spans:?}"
            );
        }
    }
}

#[test]
fn shape_back_to_square_narrows_host_again() {
    let mut core = host_with_square_box();
    let idx = shape_index(&core);
    core.set_shape_properties_native(0, 0, idx, r#"{"textWrap":"InFrontOfText"}"#)
        .expect("front");
    core.set_shape_properties_native(0, 0, idx, r#"{"textWrap":"Square"}"#)
        .expect("square again");
    let spans = host_spans(&core);
    assert!(
        spans.contains(&NARROW),
        "글 앞으로 → 어울림: 겹친 host 줄이 다시 깎여야 한다: {spans:?}"
    );
}

/// 그림도 같은 전환을 확인한다(fix31 은 글 앞/뒤로만 다시 짰다). 용지 기준 어울림 그림.
fn host_with_square_picture() -> (DocumentCore, usize) {
    let host = GROUP.repeat(2);
    let host_chars = host.chars().count();
    let jpg = std::fs::read(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("rhwp-studio/public/samples/images/moogung.jpg"),
    )
    .expect("jpg");
    let mut core = DocumentCore::new_empty();
    core.create_blank_document_native().expect("blank");
    core.insert_text_native(0, 0, 0, &host).expect("text");
    core.split_paragraph_native(0, 0, host_chars, None)
        .expect("split");
    core.insert_text_native(0, 1, 0, "다음 문단")
        .expect("text 2");
    let pic = core
        .insert_picture_native(
            0,
            0,
            host_chars,
            &[],
            &jpg,
            17008,
            5669,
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
        r#"{"treatAsChar":false,"textWrap":"Square","horzRelTo":"Paper","vertRelTo":"Paper","horzAlign":"Left","vertAlign":"Top","horzOffset":8504,"vertOffset":13000}"#,
    )
    .expect("square picture");
    (core, idx)
}

#[test]
fn picture_leaving_square_wrap_reflows_host_full_width() {
    for wrap in ["InFrontOfText", "BehindText", "TopAndBottom"] {
        let (mut core, idx) = host_with_square_picture();
        assert!(
            host_spans(&core).iter().any(|&(start, _)| start != 0),
            "전제: 어울림 그림이 host 줄을 깎는다: {:?}",
            host_spans(&core)
        );
        core.set_picture_properties_native(0, 0, idx, &format!(r#"{{"textWrap":"{wrap}"}}"#))
            .expect("wrap change");
        let spans = host_spans(&core);
        assert!(
            spans.iter().all(|&span| span == FULL),
            "그림 어울림 → {wrap}: host 줄은 모두 전폭이어야 한다: {spans:?}"
        );
    }
}
