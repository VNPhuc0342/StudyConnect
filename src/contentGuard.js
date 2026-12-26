// Chặn ngôn từ tục tĩu trên TOÀN BỘ web.
// - guardBody: middleware quét mọi chuỗi trong dữ liệu gửi lên (POST/PUT/PATCH) trước khi tới route,
//   nên mọi ô nhập (kể cả ô thêm sau này) đều được bảo vệ mà không phải nhớ gọi ở từng route.
// - guardText: dùng cho tin nhắn (thảo luận nhóm, tin nhắn riêng): có đếm số lần vi phạm & tạm khóa chat.
const M = require('./moderation');
const { db } = require('./db');
const L = require('./lib');

const FIELD_LABELS = {
  name: 'Tên nhóm', description: 'Mô tả', full_name: 'Họ tên', bio: 'Giới thiệu', message: 'Lời nhắn', reply: 'Phản hồi',
  title: 'Tiêu đề', content: 'Nội dung', reason: 'Lý do', lecturer: 'Giảng viên', schedule_note: 'Thời gian học',
  course_class: 'Lớp học phần', class_name: 'Lớp đang học', subject_name: 'Tên môn', subject_code: 'Mã môn', location: 'Địa điểm',
  note: 'Ghi chú', student_code: 'Mã sinh viên', code: 'Mã môn', text: 'Nội dung',
};
// Không quét các trường bí mật / giá trị cố định
const SKIP_KEYS = new Set(['password', 'password2', 'old_password', 'new_password', 'new_password2', 'email', 'action', 'status', 'role', 'target_type', 'semester_term', 'academic_year']);
// Các route tự xử lý (tin nhắn có đếm vi phạm) hoặc cần nhập từ cấm (admin quản lý danh sách)
const SKIP_PATHS = [/^\/groups\/\d+\/messages$/, /^\/dm\/\d+$/, /^\/admin\/banned-words/, /^\/admin\/moderation\/check$/, /^\/auth\/login$/, /^\/auth\/change-password$/];

const SOURCES = [
  [/^\/auth\/register$/, 'Đăng ký tài khoản'], [/^\/me$/, 'Hồ sơ'], [/^\/groups$/, 'Đề nghị lập nhóm'], [/^\/groups\/\d+$/, 'Sửa nhóm'],
  [/^\/groups\/\d+\/join$/, 'Xin vào nhóm'], [/^\/groups\/\d+\/sessions$/, 'Lịch học'], [/^\/groups\/\d+\/requests/, 'Duyệt thành viên'],
  [/^\/mentor-(requests|invites)/, 'Kết nối mentor'], [/^\/guides/, 'Hướng dẫn ôn tập'], [/^\/subjects\/\d+\/topics$/, 'Chủ đề ôn tập'],
  [/^\/reports$/, 'Báo cáo vi phạm'], [/^\/admin/, 'Quản trị'],
];
const sourceOf = (path) => (SOURCES.find(([re]) => re.test(path)) || [null, 'Khác'])[1];

/** Tìm chuỗi vi phạm đầu tiên trong dữ liệu (duyệt cả object/mảng lồng nhau) */
function findInBody(value, key = '') {
  if (typeof value === 'string') {
    if (SKIP_KEYS.has(key)) return null;
    const words = M.findProfanity(value);
    return words.length ? { key, value, words } : null;
  }
  if (Array.isArray(value)) {
    for (const v of value) { const r = findInBody(v, key); if (r) return r; }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) { const r = findInBody(v, k); if (r) return r; }
  }
  return null;
}

function violationError(label, words, extra = '') {
  const shown = [...new Set(words.map(M.mask))].slice(0, 3).join(', ');
  return L.bad(`${label ? `"${label}" chứa` : 'Nội dung chứa'} ngôn từ không phù hợp (${shown}). Vui lòng sửa lại.${extra}`);
}

function guardBody(req, _res, next) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method) || SKIP_PATHS.some((re) => re.test(req.path))) return next();
  const hit = findInBody(req.body);
  if (!hit) return next();
  M.logViolation(req.user?.id ?? null, null, hit.value, hit.words, sourceOf(req.path));
  next(violationError(FIELD_LABELS[hit.key] || hit.key, hit.words));
}

/** Kiểm tra một đoạn văn bản tự do (dùng cho route nhận file như tải tài liệu) */
function checkText(user, text, { label, source }) {
  const words = M.findProfanity(text || '');
  if (!words.length) return;
  M.logViolation(user?.id ?? null, null, text, words, source);
  throw violationError(label, words);
}

/**
 * Tin nhắn (nhóm / riêng): chặn + đếm vi phạm; đủ M.STRIKES lần trong 24h => tạm khóa nhắn tin M.MUTE_MIN phút.
 * @returns {void} ném lỗi nếu bị khóa hoặc vi phạm
 */
function guardMessage(user, text, { groupId = null, source, onMuted }) {
  const muted = M.muteUntil(user.id);
  if (muted) {
    const t = muted.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
    throw new L.HttpError(429, `Bạn bị tạm khóa nhắn tin đến ${t} do gửi ngôn từ không phù hợp nhiều lần.`);
  }
  const words = M.findProfanity(text);
  if (!words.length) return;
  const strikes = M.logViolation(user.id, groupId, text, words, source);
  const left = M.STRIKES - strikes;
  if (left <= 0 && onMuted) onMuted();
  const shown = [...new Set(words.map(M.mask))].slice(0, 3).join(', ');
  throw L.bad(`Tin nhắn chứa ngôn từ không phù hợp (${shown}) nên không được gửi. ` +
    (left > 0 ? `Vi phạm ${M.STRIKES} lần trong 24 giờ sẽ bị tạm khóa nhắn tin ${M.MUTE_MIN} phút (còn ${left} lần).` : `Bạn bị tạm khóa nhắn tin ${M.MUTE_MIN} phút.`));
}

module.exports = { guardBody, checkText, guardMessage, findInBody };
