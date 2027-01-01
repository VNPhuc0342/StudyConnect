// Unit test — kiểm tra từng hàm độc lập, không cần chạy server (mức "Unit testing" trong bài giảng)
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-unit-'));
const { checkCapacity, hasSlot, normalizeSlots } = require('../src/rules');
const { recommendGroups, suggestTopics, suggestSlots } = require('../src/recommender');
const { createNotifier } = require('../src/notifier');
const { findProfanity, mask } = require('../src/moderation');

test.after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

// ---------- Hàm kiểm tra sức chứa (phân tích giá trị biên) ----------
test('checkCapacity: giá trị biên 1, 2, 12, 13', () => {
  assert.equal(checkCapacity(1).ok, false);
  assert.deepEqual(checkCapacity(2), { ok: true, value: 2 });
  assert.deepEqual(checkCapacity(12), { ok: true, value: 12 });
  assert.equal(checkCapacity(13).ok, false);
});
test('checkCapacity: dữ liệu không hợp lệ', () => {
  for (const v of [undefined, null, '', 'abc', 3.5, NaN, [], {}]) assert.equal(checkCapacity(v).ok, false, String(v));
  assert.deepEqual(checkCapacity('6'), { ok: true, value: 6 }); // chuỗi số từ form
});
test('checkCapacity: không nhỏ hơn số thành viên hiện tại', () => {
  assert.equal(checkCapacity(3, 4).ok, false);
  assert.equal(checkCapacity(4, 4).ok, true);
});
test('hasSlot', () => {
  assert.equal(hasSlot(1, 2), true);
  assert.equal(hasSlot(2, 2), false);
});

// ---------- Bộ gợi ý: chịu lỗi & không lộ thông tin riêng tư ----------
const groups = [
  { id: 1, name: 'A', subject: { id: 1 }, students: 3, capacity: 6, mentors: 1, members: [{ id: 9 }], admin_note: 'bí mật' },
  { id: 2, name: 'B', subject: { id: 2 }, students: 5, capacity: 6, mentors: 2 },
];
test('recommendGroups: gợi ý đúng môn quan tâm', () => {
  const { items, fallback } = recommendGroups(groups, { interests: new Set([1]) });
  assert.equal(fallback, false);
  assert.deepEqual(items.map((g) => g.id), [1]);
  assert.ok(items[0].why.includes('Đúng môn bạn quan tâm'));
});
test('recommendGroups: scorer (dịch vụ AI) lỗi → vẫn trả danh sách dự phòng', () => {
  const { items, fallback } = recommendGroups(groups, { interests: new Set() }, { scorer: () => { throw new Error('AI down'); }, log: () => {} });
  assert.equal(fallback, true);
  assert.deepEqual(items.map((g) => g.id), [2, 1]); // nhóm đông hơn lên trước
});
test('recommendGroups: không trả về trường riêng tư (thành viên, ghi chú admin)', () => {
  const { items } = recommendGroups(groups, { interests: new Set([1, 2]) });
  for (const g of items) { assert.equal(g.members, undefined); assert.equal(g.admin_note, undefined); }
});
test('suggestTopics: bỏ qua chủ đề đã có buổi học, giữ thứ tự', () => {
  const topics = [{ id: 1, title: 'Con trỏ cơ bản', position: 2 }, { id: 2, title: 'Hàm', position: 1 }, { id: 3, title: 'Đệ quy', position: 3 }];
  const r = suggestTopics(topics, ['Buổi 1: Hàm và tham số', 'ôn con tro co ban']);
  assert.deepEqual(r.next.map((t) => t.id), [3]);
  assert.equal(r.all.find((t) => t.id === 1).covered, true);
});

// ---------- Thành phần thông báo: lỗi không làm hỏng nghiệp vụ ----------
test('notifier: lỗi CSDL chỉ ghi log, không ném lỗi', () => {
  const brokenDb = { prepare() { throw new Error('db locked'); } };
  const logs = [];
  const n = createNotifier(brokenDb, { log: (...a) => logs.push(a.join(' ')) });
  assert.equal(n.send(1, 'xin chào'), false);
  assert.equal(logs.length, 1);
});
test('notifier: gửi nhiều người, bỏ trùng', () => {
  const rows = [];
  const fakeDb = { prepare: () => ({ run: (...a) => rows.push(a) }) };
  assert.equal(createNotifier(fakeDb).sendMany([1, 2, 2, 3], 'x'), 3);
  assert.equal(rows.length, 3);
});

// ---------- Bộ lọc ngôn từ ----------
test('findProfanity: bắt biến thể né lọc, không bắt nhầm từ thường', () => {
  for (const t of ['đụ', 'Đ.M', 'vcl', 'đ1t', 'fuuuck', 'ĐỊTMẸ']) assert.ok(findProfanity(t).length, t);
  for (const t of ['buổi học', 'đeo kính', 'các bạn', 'đĩa', 'đụng lịch', 'môn VL', 'quả óc chó']) assert.equal(findProfanity(t).length, 0, t);
  assert.equal(mask('địt'), 'đ*t');
});

// ---------- Lịch rảnh ----------
test('normalizeSlots: bỏ trùng, sắp xếp, từ chối ô sai', () => {
  assert.deepEqual(normalizeSlots(['3-20', '2-19', '2-19', '2-7']).value, ['2-7', '2-19', '3-20']);
  for (const bad of [['8-10'], ['1-6'], ['1-22'], ['abc'], 'x']) assert.equal(normalizeSlots(bad).ok, false, JSON.stringify(bad));
  assert.deepEqual(normalizeSlots([]).value, []);
});
test('suggestSlots: chọn khối giờ nhiều sinh viên rảnh nhất, ưu tiên có mentor, không trùng giờ', () => {
  const r = (d, a, b) => Array.from({ length: b - a }, (_, i) => `${d}-${a + i}`);
  const members = [
    { id: 1, role: 'leader', slots: [...r(2, 19, 22), ...r(5, 8, 10)] },      // mentor
    { id: 2, role: 'member', slots: [...r(2, 19, 22), ...r(5, 8, 10)] },
    { id: 3, role: 'member', slots: [...r(2, 19, 21), ...r(5, 8, 10)] },
    { id: 4, role: 'member', slots: [...r(5, 8, 10), ...r(6, 14, 16)] },
  ];
  const s = suggestSlots(members);
  assert.deepEqual([s[0].day, s[0].start, s[0].end, s[0].students, s[0].mentorFree], [5, 8, 10, 3, true]); // T6 8–10h: 3/3 SV + mentor
  assert.deepEqual([s[1].day, s[1].start, s[1].end, s[1].students], [2, 19, 21, 2]);
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++)
    assert.ok(!(s[i].day === s[j].day && s[i].start < s[j].end && s[j].start < s[i].end), 'các gợi ý không được trùng giờ');
  assert.deepEqual(suggestSlots([{ id: 1, role: 'leader', slots: r(2, 19, 22) }]), []); // không có SV rảnh => không gợi ý
});
