// Tiện ích dùng chung: lỗi HTTP, kiểm tra dữ liệu vào, xác thực, phân quyền
const crypto = require('node:crypto');
const { db } = require('./db');

const SESSION_COOKIE = 'sc_sid';
const SESSION_TTL_MS = 1000 * 60 * 60 * 8; // 8 giờ

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const forbidden = (msg = 'Bạn không có quyền thực hiện thao tác này.') => new HttpError(403, msg);
const notFound = (msg = 'Không tìm thấy dữ liệu.') => new HttpError(404, msg);
const conflict = (msg) => new HttpError(409, msg);

// Bọc handler (kể cả async) để lỗi được chuyển về error middleware
const h = (fn) => (req, res, next) => {
  try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); }
};

// ---------- Kiểm tra dữ liệu vào ----------
function str(v, field, { min = 1, max = 200, optional = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (optional) return '';
    throw bad(`Thiếu "${field}".`);
  }
  if (typeof v !== 'string') throw bad(`"${field}" không hợp lệ.`);
  const s = v.trim();
  if (s.length < min && !(optional && s.length === 0)) throw bad(`"${field}" phải có ít nhất ${min} ký tự.`);
  if (s.length > max) throw bad(`"${field}" tối đa ${max} ký tự.`);
  return s;
}
function int(v, field, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if ((v === undefined || v === null || v === '') && optional) return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw bad(`"${field}" phải là số nguyên.`);
  if (n < min || n > max) throw bad(`"${field}" phải nằm trong khoảng ${min}–${max}.`);
  return n;
}
function oneOf(v, field, list) {
  if (!list.includes(v)) throw bad(`"${field}" không hợp lệ.`);
  return v;
}
function idList(v, field, maxLen = 20) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > maxLen) throw bad(`"${field}" không hợp lệ.`);
  const ids = [...new Set(v.map((x) => int(x, field, { min: 1 })))];
  if (ids.length) {
    const ok = db.prepare(`SELECT COUNT(*) c FROM subjects WHERE is_active=1 AND id IN (${ids.map(() => '?').join(',')})`).get(...ids).c;
    if (ok !== ids.length) throw bad('Có môn học không tồn tại hoặc đã ngừng.');
  }
  return ids;
}
/** Lớp đang học, VD: 25CTT2, 24_KTPM1, K68-CNTT */
function className(v) {
  const c = str(v, 'Lớp đang học', { min: 2, max: 20 }).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_.-]*$/.test(c)) throw bad('Lớp đang học chỉ gồm chữ, số và các ký tự - _ . (VD: 25CTT2).');
  return c;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 8 || p.length > 72) throw bad('Mật khẩu phải dài 8–72 ký tự.');
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) throw bad('Mật khẩu phải có cả chữ và số.');
  return p;
}

// ---------- Phiên đăng nhập ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').run(sha(token), userId, Date.now() + SESSION_TTL_MS);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: SESSION_TTL_MS, path: '/',
  });
}
function destroySession(req, res) {
  const t = req.cookies[SESSION_COOKIE];
  if (t) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}
function parseCookies(req, _res, next) {
  req.cookies = {};
  (req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) req.cookies[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  next();
}

const PUBLIC_USER = 'id,email,full_name,student_code,cohort,role,bio,is_locked,must_change_password,created_at';

/** Gắn req.user nếu có phiên hợp lệ. Tài khoản bị khóa => xóa toàn bộ phiên ngay lập tức. */
function loadUser(req, res, next) {
  const t = req.cookies[SESSION_COOKIE];
  if (!t) return next();
  const row = db.prepare(`SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(sha(t));
  if (!row || row.expires_at < Date.now()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(t));
    return next();
  }
  if (row.is_locked) {
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.id);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return next(new HttpError(403, 'Tài khoản của bạn đã bị khóa. Liên hệ quản trị viên.'));
  }
  delete row.password_hash;
  req.user = row;
  next();
}

const requireAuth = (req, _res, next) => (req.user ? next() : next(new HttpError(401, 'Vui lòng đăng nhập.')));
const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Vui lòng đăng nhập.'));
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};

/** Chống CSRF: mọi request thay đổi dữ liệu phải có header tùy biến (form của site khác không gửi được) */
function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'StudyConnect') return next(forbidden('Yêu cầu không hợp lệ (CSRF).'));
  next();
}

// Giới hạn số lần đăng nhập sai: 5 lần / 15 phút theo IP + email
const loginFails = new Map();
function loginLimiter(key) {
  const now = Date.now();
  const e = loginFails.get(key);
  if (e && e.until > now && e.count >= 5) {
    const mins = Math.ceil((e.until - now) / 60000);
    throw new HttpError(429, `Đăng nhập sai quá nhiều lần. Thử lại sau ${mins} phút.`);
  }
  return {
    fail() {
      const cur = loginFails.get(key);
      if (!cur || cur.until < now) loginFails.set(key, { count: 1, until: now + 15 * 60000 });
      else cur.count++;
    },
    ok() { loginFails.delete(key); },
  };
}

// Giới hạn tần suất chung (ví dụ gửi tin nhắn)
const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => t > now - windowMs);
  if (arr.length >= limit) throw new HttpError(429, 'Bạn thao tác quá nhanh, vui lòng chờ một chút.');
  arr.push(now);
  buckets.set(key, arr);
}

// ---------- Nhóm & quyền trong nhóm ----------
function groupCounts(gid) {
  return db.prepare(`SELECT
      SUM(CASE WHEN role='member' THEN 1 ELSE 0 END) AS students,
      SUM(CASE WHEN role IN ('leader','mentor') THEN 1 ELSE 0 END) AS mentors
    FROM group_members WHERE group_id=?`).get(gid);
}
function membership(gid, uid) {
  return db.prepare('SELECT role FROM group_members WHERE group_id=? AND user_id=?').get(gid, uid);
}
/** Lấy nhóm mà người dùng được phép thấy:
 *  - nhóm đã duyệt (active): mọi người
 *  - nhóm chờ duyệt / bị từ chối: chỉ người tạo và admin
 *  - nhóm bị ẩn: chỉ admin */
function getVisibleGroup(gid, user) {
  const g = db.prepare('SELECT * FROM groups WHERE id=?').get(gid);
  if (!g) throw notFound('Nhóm không tồn tại.');
  if (g.status === 'active' || user.role === 'admin') return g;
  if ((g.status === 'pending' || g.status === 'rejected') && g.created_by === user.id) return g;
  throw notFound('Nhóm không tồn tại.');
}
const STATUS_MSG = { pending: 'Nhóm đang chờ quản trị viên duyệt.', rejected: 'Nhóm đã bị từ chối.', hidden: 'Nhóm đang bị tạm ẩn.' };
/** Chỉ thành viên mới đọc được thảo luận/tài liệu/lịch — kể cả admin cũng không đọc tùy ý (bảo vệ riêng tư) */
function requireMember(gid, user) {
  const g = getVisibleGroup(gid, user);
  if (g.status !== 'active') throw forbidden(STATUS_MSG[g.status]);
  const m = membership(gid, user.id);
  if (!m) throw forbidden('Chỉ thành viên nhóm mới xem được nội dung này.');
  return { group: g, role: m.role };
}
function requireLeader(gid, user) {
  const r = requireMember(gid, user);
  if (r.role !== 'leader') throw forbidden('Chỉ trưởng nhóm (mentor phụ trách) mới thực hiện được thao tác này.');
  return r;
}
/** Duyệt người vào nhóm: CHỈ mentor của nhóm (trưởng nhóm hoặc mentor phụ) */
const isMentorRole = (role) => role === 'leader' || role === 'mentor';
function requireGroupMentor(gid, user) {
  const r = requireMember(gid, user);
  if (!isMentorRole(r.role)) throw forbidden('Chỉ mentor của nhóm mới thực hiện được thao tác này.');
  return r;
}

// Thông báo đi qua thành phần riêng (src/notifier.js) — xem giải thích tại đó
const notifier = require('./notifier').createNotifier(db);
const notify = (userId, content, link = '') => notifier.send(userId, content, link);
const notifyGroup = (gid, exceptUid, content, link) => notifier.sendToGroup(gid, exceptUid, content, link);
function audit(actorId, action, detail = '') {
  db.prepare('INSERT INTO audit_logs (actor_id,action,detail) VALUES (?,?,?)').run(actorId, action, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

module.exports = {
  notifier, className, HttpError, bad, forbidden, notFound, conflict, h, str, int, oneOf, idList, EMAIL_RE, checkPassword,
  createSession, destroySession, parseCookies, loadUser, requireAuth, requireRole, csrfGuard, loginLimiter, rateLimit,
  groupCounts, membership, getVisibleGroup, requireMember, requireLeader, requireGroupMentor, isMentorRole, notify, notifyGroup, audit, PUBLIC_USER, sha,
};
