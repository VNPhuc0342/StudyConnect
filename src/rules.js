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

module.exports = { checkCapacity, hasSlot, CAPACITY_MIN, CAPACITY_MAX };
