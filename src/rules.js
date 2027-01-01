// Quy tắc nghiệp vụ thuần (không phụ thuộc CSDL/HTTP) — dễ viết unit test.

const CAPACITY_MIN = 2;
const CAPACITY_MAX = 12;

/**
 * Kiểm tra sức chứa khi tạo/sửa nhóm.
 * @param {*} value giá trị người dùng nhập
 * @param {number} currentStudents số sinh viên đang ở trong nhóm (khi sửa)
 * @returns {{ ok: true, value: number } | { ok: false, error: string }}
 */
function checkCapacity(value, currentStudents = 0) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n)) return { ok: false, error: 'Sức chứa phải là số nguyên.' };
  if (n < CAPACITY_MIN || n > CAPACITY_MAX) return { ok: false, error: `Sức chứa phải nằm trong khoảng ${CAPACITY_MIN}–${CAPACITY_MAX}.` };
  if (n < currentStudents) return { ok: false, error: `Sức chứa không được nhỏ hơn số thành viên hiện tại (${currentStudents}).` };
  return { ok: true, value: n };
}

/** Còn chỗ cho sinh viên không (mentor không tính vào sức chứa) */
const hasSlot = (students, capacity) => students < capacity;

// ---- Lịch rảnh theo tuần ----
const DAYS = [1, 2, 3, 4, 5, 6, 7];          // 1 = Thứ 2 … 7 = Chủ nhật
const HOURS = Array.from({ length: 15 }, (_, i) => 7 + i); // khung 1 giờ bắt đầu từ 7h … 21h (kết thúc 22h)
const SLOT_RE = /^([1-7])-(\d{1,2})$/;

/** Chuẩn hóa danh sách ô rảnh: bỏ trùng, bỏ ô không hợp lệ => ném lỗi nếu có ô sai định dạng */
function normalizeSlots(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'Lịch rảnh phải là danh sách ô.' };
  if (list.length > DAYS.length * HOURS.length) return { ok: false, error: 'Quá nhiều ô lịch rảnh.' };
  const out = new Set();
  for (const x of list) {
    const m = SLOT_RE.exec(String(x));
    if (!m || !HOURS.includes(Number(m[2]))) return { ok: false, error: `Ô lịch rảnh không hợp lệ: ${String(x).slice(0, 10)}` };
    out.add(`${m[1]}-${Number(m[2])}`);
  }
  return { ok: true, value: [...out].sort((a, b) => { const [d1, h1] = a.split('-').map(Number), [d2, h2] = b.split('-').map(Number); return d1 - d2 || h1 - h2; }) };
}

module.exports = { checkCapacity, hasSlot, CAPACITY_MIN, CAPACITY_MAX, DAYS, HOURS, normalizeSlots };
