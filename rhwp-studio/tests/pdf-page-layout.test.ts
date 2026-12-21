// [iPad fix48] 인쇄 배치: 문서 쪽을 A4 용지에 돌리지 않고 맞추거나, 한 장에 두 쪽씩 모은다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  A4_H_PT, A4_W_PT, PdfPageSink, fitIntoSlot, planSheet,
} from '../src/command/pdf-page-layout.ts';

const MM = 72 / 25.4;
const B5_LONG = 257 * MM;
const B5_SHORT = 182 * MM;

/** PdfBuilder 의 obj/stream/reserve 만 흉내 낸다. */
function fakePdf() {
  const objs = new Map<number, string>();
  let next = 10;
  return {
    objs,
    reserve: () => next++,
    obj: (id: number, body: string) => { objs.set(id, body); },
    stream: (id: number, dict: string, data: Uint8Array) => {
      objs.set(id, `<<${dict}>> ${new TextDecoder().decode(data)}`);
    },
  };
}

const near = (a: number, b: number, eps = 0.01) => Math.abs(a - b) <= eps;

test('A4 맞춤: B5 세로 쪽은 A4 세로를 꽉 채우도록 커지고 돌지 않는다', () => {
  const plan = planSheet('a4-fit', B5_SHORT, B5_LONG);
  assert.equal(plan.sheetW, A4_W_PT);
  assert.equal(plan.sheetH, A4_H_PT);
  const [s, b, c, d, tx, ty] = fitIntoSlot(B5_SHORT, B5_LONG, plan.slots[0]);
  assert.equal(b, 0); assert.equal(c, 0); assert.equal(s, d);
  assert.ok(s > 1.15 && s < 1.16, `scale ${s}`);
  // 가운데 배치, 용지 밖으로 나가지 않음
  assert.ok(tx >= -0.01 && ty >= -0.01);
  assert.ok(near(tx * 2 + B5_SHORT * s, A4_W_PT));
  assert.ok(near(ty * 2 + B5_LONG * s, A4_H_PT));
});

test('A4 맞춤: B5 가로 쪽도 A4 세로 용지에 똑바로(회전 없이) 놓인다', () => {
  const plan = planSheet('a4-fit', B5_LONG, B5_SHORT);
  assert.equal(plan.sheetW, A4_W_PT);
  assert.equal(plan.sheetH, A4_H_PT);
  const [s, b, c, , tx] = fitIntoSlot(B5_LONG, B5_SHORT, plan.slots[0]);
  assert.equal(b, 0); assert.equal(c, 0);
  assert.ok(near(B5_LONG * s, A4_W_PT), '가로 폭을 용지 폭에 맞춘다');
  assert.ok(near(tx, 0));
});

test('2쪽 모아 찍기: B5 가로 두 쪽은 A4 세로에 위·아래로, 첫 쪽이 위', () => {
  const plan = planSheet('a4-2up', B5_LONG, B5_SHORT);
  assert.equal(plan.sheetW, A4_W_PT);
  assert.equal(plan.sheetH, A4_H_PT);
  assert.equal(plan.slots.length, 2);
  const top = fitIntoSlot(B5_LONG, B5_SHORT, plan.slots[0]);
  const bottom = fitIntoSlot(B5_LONG, B5_SHORT, plan.slots[1]);
  assert.ok(top[5] > bottom[5], '첫 쪽이 위(PDF y가 더 큼)');
  const s = top[0];
  assert.ok(s > 0.81 && s < 0.82, `scale ${s}`);
  // 두 쪽이 겹치지 않고 용지 안에 든다
  assert.ok(bottom[5] + B5_SHORT * s <= top[5] + 0.01);
  assert.ok(top[5] + B5_SHORT * s <= A4_H_PT + 0.01);
  assert.ok(bottom[5] >= -0.01);
});

test('2쪽 모아 찍기: B5 세로 두 쪽은 A4 가로에 좌·우로 나란히', () => {
  const plan = planSheet('a4-2up', B5_SHORT, B5_LONG);
  assert.equal(plan.sheetW, A4_H_PT);
  assert.equal(plan.sheetH, A4_W_PT);
  const left = fitIntoSlot(B5_SHORT, B5_LONG, plan.slots[0]);
  const right = fitIntoSlot(B5_SHORT, B5_LONG, plan.slots[1]);
  assert.ok(left[4] < right[4], '첫 쪽이 왼쪽');
  assert.ok(left[4] + B5_SHORT * left[0] <= right[4] + 0.01);
});

test('PdfPageSink original: 쪽 크기 그대로 쪽 객체를 만든다', () => {
  const pdf = fakePdf();
  const sink = new PdfPageSink(pdf as any, 1, 'original');
  sink.addPage(500, 700, '', new TextEncoder().encode('0 0 m'), '/Font << /F0 3 0 R >>');
  const ids = sink.finish();
  assert.equal(ids.length, 1);
  const page = pdf.objs.get(ids[0])!;
  assert.match(page, /\/MediaBox \[0 0 500 700\]/);
  assert.match(page, /\/Resources << \/Font << \/F0 3 0 R >> >>/);
});

test('PdfPageSink 2up: 홀수 쪽은 마지막 용지에 한 쪽만, 자원은 Form XObject 안에 보존', () => {
  const pdf = fakePdf();
  const sink = new PdfPageSink(pdf as any, 1, 'a4-2up');
  for (let i = 0; i < 3; i++) {
    sink.addPage(B5_LONG, B5_SHORT, ' /Filter /FlateDecode', new TextEncoder().encode(`page${i}`), `/Font << /F${i} 3 0 R >>`);
  }
  const ids = sink.finish();
  assert.equal(ids.length, 2, '3쪽 → 2장');
  const sheet1 = pdf.objs.get(ids[0])!;
  const sheet2 = pdf.objs.get(ids[1])!;
  assert.match(sheet1, /\/MediaBox \[0 0 595\.276 841\.89\]/);
  assert.match(sheet1, /\/XObject << \/P0 \d+ 0 R \/P1 \d+ 0 R >>/);
  assert.match(sheet2, /\/XObject << \/P0 \d+ 0 R >>/);
  const forms = [...pdf.objs.values()].filter((v) => v.includes('/Subtype /Form'));
  assert.equal(forms.length, 3);
  forms.forEach((v, i) => {
    assert.match(v, new RegExp(`/Resources << /Font << /F${i} 3 0 R >> >> /Filter /FlateDecode>> page${i}$`));
  });
  const contents = [...pdf.objs.values()].filter((v) => v.includes(' Do Q'));
  assert.equal(contents.length, 2);
  assert.match(contents[0], /cm \/P0 Do Q\nq .* cm \/P1 Do Q/);
});
