// Đăng ký, đăng nhập, đăng xuất, hồ sơ, đăng ký làm mentor
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, tx } = require('../db');
const L = require('../lib');

const r = express.Router();
const CUR_YEAR = new Date().getFullYear();
const DUMMY_HASH = bcrypt.hashSync('dummy-password-0', 10);

function userWithSubjects(id) {
  const u = db.prepare(`SELECT ${L.PUBLIC_USER} FROM users WHERE id=?`).get(id);
  u.subjects = db.prepare('SELECT s.id,s.code,s.name FROM user_subjects us JOIN subjects s ON s.id=us.subject_id WHERE us.user_id=?').all(id);
  u.unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND is_read=0').get(id).c;
  u.dm_unread = db.prepare('SELECT COUNT(*) c FROM direct_messages WHERE recipient_id=? AND is_read=0 AND is_deleted=0').get(id).c;
  return u;
}

r.post('/auth/register', L.h(async (req, res) => {
  const b = req.body || {};
  const email = L.str(b.email, 'Email', { max: 120 }).toLowerCase();
  if (!L.EMAIL_RE.test(email)) throw L.bad('Email không hợp lệ.');
  const password = L.checkPassword(b.password);
  const full_name = L.str(b.full_name, 'Họ tên', { min: 2, max: 80 });
  const student_code = L.str(b.student_code, 'Mã sinh viên', { min: 4, max: 20 });
  if (!/^[A-Za-z0-9]+$/.test(student_code)) throw L.bad('Mã sinh viên chỉ gồm chữ và số.');
  const cohort = L.int(b.cohort, 'Khóa (năm nhập học)', { min: 2000, max: CUR_YEAR });
  const subject_ids = L.idList(b.subject_ids, 'Môn học quan tâm');
  // LỖ HỔNG ĐÃ CHẶN: người dùng KHÔNG được tự chọn role. Mọi tài khoản mới là mentee;
  // chỉ quản trị viên mới cấp quyền mentor. Trường "role" trong body bị bỏ qua.
  if (db.prepare('SELECT 1 FROM users WHERE email=? OR student_code=?').get(email, student_code))
    throw L.conflict('Email hoặc mã sinh viên đã được sử dụng.');
  const hash = await bcrypt.hash(password, 10);
  const id = tx(() => {
    const info = db.prepare('INSERT INTO users (email,password_hash,full_name,student_code,cohort,role) VALUES (?,?,?,?,?,\'mentee\')')
      .run(email, hash, full_name, student_code, cohort);
    const uid = Number(info.lastInsertRowid);
    subject_ids.forEach((s) => db.prepare('INSERT INTO user_subjects VALUES (?,?)').run(uid, s));
    return uid;
  });
  L.createSession(res, id);
  res.status(201).json({ user: userWithSubjects(id) });
}));

r.post('/auth/login', L.h(async (req, res) => {
  const email = L.str(req.body?.email, 'Email', { max: 120 }).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const lim = L.loginLimiter(`${req.ip}|${email}`);
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  // So sánh với hash giả khi không có user để thời gian phản hồi tương đương (tránh dò email)
  const ok = await bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) { lim.fail(); throw new L.HttpError(401, 'Email hoặc mật khẩu không đúng.'); }
  if (u.is_locked) throw L.forbidden('Tài khoản của bạn đã bị khóa. Liên hệ quản trị viên.');
  lim.ok();
  L.createSession(res, u.id);
  res.json({ user: userWithSubjects(u.id) });
}));

r.post('/auth/logout', (req, res) => { L.destroySession(req, res); res.json({ ok: true }); });

r.get('/auth/me', (req, res) => res.json({ user: req.user ? userWithSubjects(req.user.id) : null }));

r.post('/auth/change-password', L.requireAuth, L.h(async (req, res) => {
  const u = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
  if (!(await bcrypt.compare(String(req.body?.old_password || ''), u.password_hash))) throw L.bad('Mật khẩu hiện tại không đúng.');
  const np = L.checkPassword(req.body?.new_password);
  if (np === req.body.old_password) throw L.bad('Mật khẩu mới phải khác mật khẩu cũ.');
  db.prepare('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?').run(await bcrypt.hash(np, 10), req.user.id);
  // Đăng xuất mọi thiết bị khác
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.user.id);
  L.createSession(res, req.user.id);
  res.json({ ok: true });
}));

// Danh sách môn công khai cho form đăng ký (chỉ mã/tên)
r.get('/public/subjects', (_req, res) => res.json(db.prepare('SELECT id,code,name FROM subjects WHERE is_active=1 ORDER BY name').all()));

r.get('/subjects', L.requireAuth, (_req, res) => {
  res.json(db.prepare('SELECT id,code,name,credits FROM subjects WHERE is_active=1 ORDER BY name').all());
});

r.put('/me', L.requireAuth, L.h((req, res) => {
  const b = req.body || {};
  const full_name = L.str(b.full_name, 'Họ tên', { min: 2, max: 80 });
  const bio = L.str(b.bio, 'Giới thiệu', { max: 500, optional: true });
  const ids = L.idList(b.subject_ids, 'Môn học');
  tx(() => {
    db.prepare('UPDATE users SET full_name=?, bio=? WHERE id=?').run(full_name, bio, req.user.id);
    // Mentor không tự đổi danh sách môn hướng dẫn (đã được admin duyệt) — chỉ mentee đổi môn quan tâm
    if (req.user.role === 'mentee') {
      db.prepare('DELETE FROM user_subjects WHERE user_id=?').run(req.user.id);
      ids.forEach((s) => db.prepare('INSERT INTO user_subjects VALUES (?,?)').run(req.user.id, s));
    }
  });
  res.json({ user: userWithSubjects(req.user.id) });
}));

// ----- Thông báo -----
r.get('/notifications', L.requireAuth, (req, res) => {
  res.json(db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.user.id));
});
r.post('/notifications/read-all', L.requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(req.user.id);
  res.json({ ok: true });
});

module.exports = r;
