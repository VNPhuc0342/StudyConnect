// Nhóm học tập: tìm kiếm, tạo, tham gia/rời, duyệt yêu cầu, thảo luận, tài liệu, lịch học
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const multer = require('multer');
const { db, tx, DATA_DIR } = require('../db');
const L = require('../lib');
const M = require('../moderation');
const G = require('../contentGuard');
const { recommendGroups, suggestTopics, suggestSlots } = require('../recommender');
const { checkCapacity, normalizeSlots } = require('../rules');

const r = express.Router();
r.use(L.requireAuth);

const MAX_MENTORS_PER_GROUP = 3;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.md', '.zip', '.png', '.jpg', '.jpeg', '.c', '.cpp', '.h', '.py', '.java'];
const MAX_FILE = 10 * 1024 * 1024;

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    // Tên file lưu trên server là ngẫu nhiên => không ghi đè, không path traversal
    filename: (_req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: MAX_FILE, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) return cb(L.bad(`Định dạng ${ext || '(không rõ)'} không được phép.`));
    cb(null, true);
  },
});

const gid = (req) => L.int(req.params.id, 'Mã nhóm', { min: 1 });
const CUR_YEAR = new Date().getFullYear();

function groupMentors(id) {
  return db.prepare("SELECT u.id, u.full_name, gm.role FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? AND gm.role IN ('leader','mentor') ORDER BY gm.role='leader' DESC").all(id);
}
function groupCard(g, user) {
  const c = L.groupCounts(g.id);
  const m = L.membership(g.id, user.id);
  const pending = db.prepare("SELECT id FROM join_requests WHERE group_id=? AND user_id=? AND status='pending'").get(g.id, user.id);
  const card = {
    id: g.id, name: g.name, description: g.description, capacity: g.capacity,
    schedule_note: g.schedule_note, status: g.status, created_at: g.created_at,
    subject: { id: g.subject_id, code: g.subject_code, name: g.subject_name, credits: g.credits },
    semester: g.semester, lecturer: g.lecturer, course_class: g.course_class,
    leader: g.leader_id ? { id: g.leader_id, full_name: g.leader_name } : null, // trưởng nhóm = mentor phụ trách
    creator: { id: g.created_by, full_name: g.creator_name },
    mentor_list: groupMentors(g.id),
    students: c.students || 0, mentors: c.mentors || 0,
    is_full: (c.students || 0) >= g.capacity,
    my_role: m ? m.role : null, pending_request_id: pending ? pending.id : null,
  };
  // Ghi chú của admin chỉ người tạo nhóm và admin thấy
  if (g.created_by === user.id || user.role === 'admin') card.admin_note = g.admin_note;
  return card;
}
const GROUP_SELECT = `SELECT g.*, u.full_name leader_name, cr.full_name creator_name
  FROM groups g LEFT JOIN users u ON u.id=g.leader_id JOIN users cr ON cr.id=g.created_by`;

// ---------- Tìm kiếm nhóm ----------
r.get('/groups', L.h((req, res) => {
  const where = [];
  const args = [];
  if (req.query.mine === '1') {
    // Nhóm của tôi: gồm cả nhóm mình tạo đang chờ duyệt / bị từ chối
    where.push(`EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?)
      AND (g.status='active' OR (g.created_by=? AND g.status IN ('pending','rejected')))`);
    args.push(req.user.id, req.user.id);
  } else where.push("g.status='active'");
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  if (q) { where.push('(g.name LIKE ? OR g.description LIKE ? OR g.subject_name LIKE ? OR g.subject_code LIKE ? OR g.lecturer LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
  if (req.query.subject_id) { where.push('g.subject_id=?'); args.push(L.int(req.query.subject_id, 'Môn học', { min: 1 })); }
  if (req.query.time) { where.push('g.schedule_note LIKE ?'); args.push(`%${String(req.query.time).slice(0, 30)}%`); }
  let rows = db.prepare(`${GROUP_SELECT} WHERE ${where.join(' AND ')} ORDER BY g.created_at DESC LIMIT 200`).all(...args).map((g) => groupCard(g, req.user));
  if (req.query.has_slot === '1') rows = rows.filter((g) => !g.is_full);
  res.json(rows);
}));

// ---------- Gợi ý nhóm (rule-based; có fallback — Fault Tolerance). Chỉ cho mentee ----------
r.get('/groups/recommended', L.h((req, res) => {
  if (req.user.role !== 'mentee') return res.json([]);
  const candidates = db.prepare(`${GROUP_SELECT} WHERE g.status='active'`).all().map((g) => groupCard(g, req.user))
    .filter((g) => !g.my_role && !g.is_full && !g.pending_request_id && g.mentors > 0);
  const interests = new Set(db.prepare('SELECT subject_id FROM user_subjects WHERE user_id=?').all(req.user.id).map((x) => x.subject_id));
  // Bộ gợi ý tách riêng (src/recommender.js): chỉ nhận thông tin công khai, có phương án dự phòng khi lỗi
  const { items } = recommendGroups(candidates, { interests }, req.app.locals.scorer ? { scorer: req.app.locals.scorer } : {});
  res.json(items);
}));

// ---------- Gợi ý chủ đề ôn tập cho nhóm (chỉ thành viên) ----------
r.get('/groups/:id/topics', L.h((req, res) => {
  const id = gid(req);
  const { group } = L.requireMember(id, req.user);
  const topics = group.subject_id ? db.prepare('SELECT id,title,description,position FROM subject_topics WHERE subject_id=?').all(group.subject_id) : [];
  const titles = db.prepare('SELECT title FROM study_sessions WHERE group_id=?').all(id).map((x) => x.title);
  res.json(suggestTopics(topics, titles));
}));

// ---------- Tạo nhóm (gửi admin duyệt) ----------
function capacityOrThrow(v, current = 0) {
  const r = checkCapacity(v, current);
  if (!r.ok) throw L.bad(r.error);
  return r.value;
}
/** Đọc & kiểm tra đầy đủ thông tin môn học + nhóm */
function readFullGroup(b) {
  const code = L.str(b.subject_code, 'Mã môn', { min: 3, max: 20 }).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9]+$/.test(code)) throw L.bad('Mã môn chỉ gồm chữ và số (VD: CSC10012).');
  const term = L.oneOf(b.semester_term, 'Học kỳ', ['HK1', 'HK2', 'HK3']);
  const year = L.str(b.academic_year, 'Năm học', { max: 9 });
  const m = /^(\d{4})-(\d{4})$/.exec(year);
  if (!m || +m[2] !== +m[1] + 1 || +m[1] < CUR_YEAR - 1 || +m[1] > CUR_YEAR + 1) throw L.bad(`Năm học không hợp lệ (VD: ${CUR_YEAR}-${CUR_YEAR + 1}).`);
  const d = {
    name: L.str(b.name, 'Tên nhóm', { min: 3, max: 80 }),
    subject_code: code,
    subject_name: L.str(b.subject_name, 'Tên môn', { min: 2, max: 120 }),
    credits: L.int(b.credits, 'Số tín chỉ', { min: 1, max: 10 }),
    semester: `${term} ${year}`,
    lecturer: L.str(b.lecturer, 'Giảng viên phụ trách', { min: 3, max: 80 }),
    course_class: L.str(b.course_class, 'Lớp học phần', { max: 30, optional: true }),
    description: L.str(b.description, 'Mục tiêu / nội dung ôn tập', { min: 20, max: 1000 }),
    capacity: capacityOrThrow(b.capacity), // biên 2..12 theo yêu cầu (src/rules.js)
    schedule_note: L.str(b.schedule_note, 'Thời gian học', { min: 3, max: 100 }),
  };
  // Nếu mã môn đã có trong hệ thống thì tên & tín chỉ phải khớp (tránh khai báo sai môn)
  const sub = db.prepare('SELECT * FROM subjects WHERE code=?').get(code);
  if (sub) {
    if (!sub.is_active) throw L.bad(`Môn ${code} đã ngừng hoạt động.`);
    const norm = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
    if (norm(sub.name) !== norm(d.subject_name) || sub.credits !== d.credits)
      throw L.bad(`Mã ${code} là môn "${sub.name}" (${sub.credits} tín chỉ). Vui lòng kiểm tra lại thông tin môn học.`);
    d.subject_name = sub.name;
  }
  return d;
}
const MAX_PENDING_GROUPS = 3;
function notifyAdmins(content, link) {
  db.prepare("SELECT id FROM users WHERE role='admin' AND is_locked=0").all().forEach((a) => L.notify(a.id, content, link));
}

r.post('/groups', L.requireRole('mentee'), L.h((req, res) => {
  const d = readFullGroup(req.body || {});
  const myClass = L.className(req.body?.class_name);
  const id = tx(() => {
    const pend = db.prepare("SELECT COUNT(*) c FROM groups WHERE created_by=? AND status='pending'").get(req.user.id).c;
    if (pend >= MAX_PENDING_GROUPS) throw L.bad(`Bạn đang có ${pend} nhóm chờ duyệt, vui lòng chờ admin xử lý.`);
    if (db.prepare("SELECT 1 FROM groups WHERE created_by=? AND subject_code=? AND status IN ('pending','active')").get(req.user.id, d.subject_code))
      throw L.conflict(`Bạn đã có nhóm môn ${d.subject_code} đang hoạt động hoặc chờ duyệt.`);
    const info = db.prepare(`INSERT INTO groups (name,subject_code,subject_name,credits,semester,lecturer,course_class,description,capacity,schedule_note,created_by,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending')`).run(d.name, d.subject_code, d.subject_name, d.credits, d.semester, d.lecturer, d.course_class, d.description, d.capacity, d.schedule_note, req.user.id);
    const g = Number(info.lastInsertRowid);
    // Người đề nghị là THÀNH VIÊN; quyền trưởng nhóm thuộc về mentor được admin phân công khi duyệt
    db.prepare("INSERT INTO group_members (group_id,user_id,role,class_name) VALUES (?,?,'member',?)").run(g, req.user.id, myClass);
    return g;
  });
  notifyAdmins(`${req.user.full_name} đề nghị lập nhóm "${d.name}" (${d.subject_code}).`, '#/admin/groups');
  res.status(201).json({ id, status: 'pending' });
}));

// ---------- Chi tiết nhóm ----------
r.get('/groups/:id', L.h((req, res) => {
  const id = gid(req);
  L.getVisibleGroup(id, req.user);
  const g = db.prepare(`${GROUP_SELECT} WHERE g.id=?`).get(id);
  const card = groupCard(g, req.user);
  // Danh sách thành viên chỉ hiển thị cho thành viên (và admin để quản trị); người ngoài chỉ thấy số lượng
  if (card.my_role || req.user.role === 'admin') {
    card.members = db.prepare(`SELECT u.id,u.full_name,u.cohort,u.role account_role,gm.role,gm.class_name,gm.joined_at
      FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? ORDER BY CASE gm.role WHEN 'leader' THEN 0 WHEN 'mentor' THEN 1 ELSE 2 END, gm.joined_at`).all(id);
  }
  if (card.my_role === 'mentor' || card.my_role === 'leader')
    card.pending_requests = db.prepare("SELECT COUNT(*) c FROM join_requests WHERE group_id=? AND status='pending'").get(id).c;
  res.json(card);
}));

/** Sửa thông tin nhóm: CHỈ trưởng nhóm (mentor) hoặc admin. Mentee (kể cả người đề nghị) không được sửa. */
r.put('/groups/:id', L.h((req, res) => {
  const id = gid(req);
  const g = L.getVisibleGroup(id, req.user);
  if (req.user.role === 'mentee') throw L.forbidden('Sinh viên (mentee) không được sửa thông tin nhóm. Liên hệ mentor trưởng nhóm.');
  if (req.user.role !== 'admin' && (g.leader_id !== req.user.id || L.membership(id, req.user.id)?.role !== 'leader'))
    throw L.forbidden('Chỉ trưởng nhóm (mentor phụ trách) hoặc quản trị viên được sửa thông tin nhóm.');
  if (g.status !== 'active' && g.status !== 'hidden') throw L.bad('Nhóm chưa được duyệt nên không thể sửa.');
  const b = req.body || {};
  // Thông tin môn học đã được admin duyệt nên bị khóa; chỉ sửa thông tin sinh hoạt nhóm
  const d = {
    name: L.str(b.name ?? g.name, 'Tên nhóm', { min: 3, max: 80 }),
    description: L.str(b.description ?? g.description, 'Mục tiêu / nội dung ôn tập', { min: 20, max: 1000 }),
    capacity: capacityOrThrow(b.capacity ?? g.capacity),
    schedule_note: L.str(b.schedule_note ?? g.schedule_note, 'Thời gian học', { min: 3, max: 100 }),
  };
  tx(() => {
    capacityOrThrow(d.capacity, L.groupCounts(id).students || 0);
    db.prepare('UPDATE groups SET name=?,description=?,capacity=?,schedule_note=? WHERE id=?').run(d.name, d.description, d.capacity, d.schedule_note, id);
  });
  if (req.user.role === 'admin') L.audit(req.user.id, 'group.update', `#${id}`);
  res.json({ ok: true });
}));

function deleteGroupFiles(id) {
  db.prepare('SELECT stored_name FROM documents WHERE group_id=?').all(id).forEach((d) => {
    fs.rm(path.join(UPLOAD_DIR, d.stored_name), { force: true }, () => {});
  });
}
r.delete('/groups/:id', L.h((req, res) => {
  const id = gid(req);
  const g = L.getVisibleGroup(id, req.user);
  // Giải tán: trưởng nhóm (mentor) hoặc admin. Người đề nghị chỉ được HỦY đề nghị khi nhóm chưa được duyệt
  const canCancel = g.created_by === req.user.id && (g.status === 'pending' || g.status === 'rejected');
  if (g.leader_id !== req.user.id && req.user.role !== 'admin' && !canCancel) throw L.forbidden('Chỉ trưởng nhóm (mentor) hoặc quản trị viên được giải tán nhóm.');
  if (g.status === 'active') L.notifyGroup(id, req.user.id, `Nhóm "${g.name}" đã bị giải tán.`, '#/groups');
  deleteGroupFiles(id);
  db.prepare('DELETE FROM groups WHERE id=?').run(id);
  if (req.user.role === 'admin') L.audit(req.user.id, 'group.delete', `#${id} ${g.name}`);
  res.json({ ok: true });
}));

// ---------- Tham gia / rời nhóm ----------
/** Thêm thành viên trong transaction — kiểm tra trùng & sức chứa ngay trong khóa ghi để 2 người không cùng chiếm chỗ cuối */
function addMember(groupId, userId, asRole, className = '') {
  const g = db.prepare('SELECT * FROM groups WHERE id=?').get(groupId);
  if (!g || g.status !== 'active') throw L.notFound('Nhóm không tồn tại hoặc chưa được duyệt.');
  if (L.membership(groupId, userId)) throw L.conflict('Người này đã là thành viên của nhóm.');
  const c = L.groupCounts(groupId);
  if (asRole === 'mentor') {
    if ((c.mentors || 0) >= MAX_MENTORS_PER_GROUP) throw L.conflict(`Nhóm đã đủ ${MAX_MENTORS_PER_GROUP} mentor.`);
  } else if ((c.students || 0) >= g.capacity) {
    throw L.conflict('Nhóm đã đủ thành viên.');
  }
  db.prepare('INSERT INTO group_members (group_id,user_id,role,class_name) VALUES (?,?,?,?)').run(groupId, userId, asRole, className);
  return g;
}

/** Xin tham gia: chỉ mentee, BẮT BUỘC nhập lớp đang học, luôn phải chờ mentor của nhóm duyệt */
r.post('/groups/:id/join', L.h((req, res) => {
  if (req.user.role !== 'mentee') throw L.forbidden(req.user.role === 'mentor'
    ? 'Mentor được quản trị viên phân công vào nhóm hoặc nhận lời mời từ mentee.'
    : 'Quản trị viên không tham gia nhóm học tập.');
  const id = gid(req);
  const class_name = L.className(req.body?.class_name);
  const message = L.str(req.body?.message, 'Lời nhắn', { max: 300, optional: true });
  tx(() => {
    const g = db.prepare('SELECT * FROM groups WHERE id=?').get(id);
    if (!g || g.status !== 'active') throw L.notFound('Nhóm không tồn tại hoặc chưa được duyệt.');
    if (L.membership(id, req.user.id)) throw L.conflict('Bạn đã là thành viên của nhóm này.');
    if (db.prepare("SELECT 1 FROM join_requests WHERE group_id=? AND user_id=? AND status='pending'").get(id, req.user.id))
      throw L.conflict('Bạn đã gửi yêu cầu, vui lòng chờ mentor của nhóm duyệt.');
    const c = L.groupCounts(id);
    if ((c.students || 0) >= g.capacity) throw L.conflict('Nhóm đã đủ thành viên.');
    const mentors = groupMentors(id);
    if (!mentors.length) throw L.conflict('Nhóm hiện chưa có mentor để duyệt yêu cầu. Vui lòng thử lại sau.');
    db.prepare('INSERT INTO join_requests (group_id,user_id,class_name,message) VALUES (?,?,?,?)').run(id, req.user.id, class_name, message);
    mentors.forEach((m) => L.notify(m.id, `${req.user.full_name} (lớp ${class_name}) xin tham gia nhóm "${g.name}".`, `#/groups/${id}/requests`));
  });
  res.json({ status: 'pending' });
}));

r.delete('/groups/:id/requests/mine', L.h((req, res) => {
  const id = gid(req);
  db.prepare("UPDATE join_requests SET status='cancelled' WHERE group_id=? AND user_id=? AND status='pending'").run(id, req.user.id);
  res.json({ ok: true });
}));

r.post('/groups/:id/leave', L.h((req, res) => {
  const id = gid(req);
  const { group, role } = L.requireMember(id, req.user);
  if (role === 'leader') {
    if ((L.groupCounts(id).mentors || 0) > 1) throw L.bad('Trưởng nhóm cần chuyển quyền cho mentor khác của nhóm trước khi rời.');
    throw L.bad('Bạn là mentor duy nhất của nhóm. Liên hệ quản trị viên để phân công mentor thay thế trước khi rời.');
  }
  db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(id, req.user.id);
  if (group.leader_id) L.notify(group.leader_id, `${req.user.full_name} đã rời nhóm "${group.name}".`, `#/groups/${id}`);
  res.json({ ok: true });
}));

r.post('/groups/:id/transfer', L.h((req, res) => {
  const id = gid(req);
  const { group } = L.requireLeader(id, req.user);
  const to = L.int(req.body?.user_id, 'Thành viên', { min: 1 });
  const m = L.membership(id, to);
  if (!m || m.role !== 'mentor') throw L.bad('Quyền trưởng nhóm chỉ chuyển được cho một mentor khác của nhóm.');
  tx(() => {
    db.prepare("UPDATE group_members SET role='mentor' WHERE group_id=? AND user_id=?").run(id, req.user.id);
    db.prepare("UPDATE group_members SET role='leader' WHERE group_id=? AND user_id=?").run(id, to);
    db.prepare('UPDATE groups SET leader_id=? WHERE id=?').run(to, id);
  });
  L.notify(to, `Bạn đã trở thành trưởng nhóm "${group.name}".`, `#/groups/${id}`);
  res.json({ ok: true });
}));

/** Mời rời nhóm: mentor của nhóm (trưởng nhóm/mentor phụ), chỉ áp dụng cho thành viên thường (mentor do admin quản lý) */
r.delete('/groups/:id/members/:uid', L.h((req, res) => {
  const id = gid(req);
  const { group, role } = L.requireMember(id, req.user);
  if (role === 'member') throw L.forbidden();
  const uid = L.int(req.params.uid, 'Thành viên', { min: 1 });
  if (uid === req.user.id) throw L.bad('Không thể tự mời mình ra khỏi nhóm.');
  const target = L.membership(id, uid);
  if (!target) throw L.notFound('Người này không ở trong nhóm.');
  if (target.role !== 'member') throw L.forbidden('Chỉ mời được thành viên thường rời nhóm.');
  db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(id, uid);
  L.notify(uid, `Bạn đã được mời rời khỏi nhóm "${group.name}".`, '#/groups');
  res.json({ ok: true });
}));

/** Mentor & trưởng nhóm xem yêu cầu; chỉ mentor được duyệt */
r.get('/groups/:id/requests', L.h((req, res) => {
  const id = gid(req);
  const { role } = L.requireMember(id, req.user);
  if (role === 'member') throw L.forbidden();
  res.json(db.prepare(`SELECT jr.*, u.full_name, u.cohort, u.student_code FROM join_requests jr JOIN users u ON u.id=jr.user_id
    WHERE jr.group_id=? AND jr.status='pending' ORDER BY jr.id`).all(id));
}));

r.post('/groups/:id/requests/:rid', L.h((req, res) => {
  const id = gid(req);
  const { group } = L.requireGroupMentor(id, req.user);
  const rid = L.int(req.params.rid, 'Yêu cầu', { min: 1 });
  const action = L.oneOf(req.body?.action, 'Hành động', ['approve', 'reject']);
  const note = L.str(req.body?.note, 'Ghi chú', { max: 300, optional: true });
  tx(() => {
    const jr = db.prepare("SELECT * FROM join_requests WHERE id=? AND group_id=? AND status='pending'").get(rid, id);
    if (!jr) throw L.notFound('Yêu cầu không tồn tại hoặc đã được xử lý.');
    if (action === 'approve') {
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(jr.user_id);
      if (!u || u.is_locked || u.role !== 'mentee') throw L.bad('Tài khoản này không còn hợp lệ để tham gia nhóm.');
      addMember(id, u.id, 'member', jr.class_name); // kiểm tra lại sức chứa tại thời điểm duyệt
    }
    db.prepare('UPDATE join_requests SET status=?, handled_by=?, note=? WHERE id=?').run(action === 'approve' ? 'approved' : 'rejected', req.user.id, note, rid);
    L.notify(jr.user_id, action === 'approve' ? `Mentor đã duyệt bạn vào nhóm "${group.name}". Hãy chọn lịch rảnh trong tab Lịch rảnh để nhóm chốt giờ học.` : `Yêu cầu tham gia "${group.name}" bị từ chối.${note ? ' ' + note : ''}`, `#/groups/${id}`);
  });
  res.json({ ok: true });
}));

/** Mentor: tất cả yêu cầu đang chờ trong các nhóm mình hướng dẫn */
r.get('/my/join-requests', L.requireRole('mentor'), L.h((req, res) => {
  res.json(db.prepare(`SELECT jr.*, u.full_name, u.cohort, u.student_code, g.name group_name, g.subject_name, g.capacity,
      (SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id AND x.role='member') students
    FROM join_requests jr JOIN groups g ON g.id=jr.group_id AND g.status='active'
    JOIN group_members gm ON gm.group_id=g.id AND gm.user_id=? AND gm.role IN ('leader','mentor')
    JOIN users u ON u.id=jr.user_id WHERE jr.status='pending' ORDER BY jr.id`).all(req.user.id));
}));

// ---------- Thảo luận ----------
r.get('/groups/:id/messages', L.h((req, res) => {
  const id = gid(req);
  L.requireMember(id, req.user);
  const after = L.int(req.query.after || 0, 'after', { min: 0 });
  res.json(db.prepare(`SELECT m.id,m.user_id,m.created_at,m.is_deleted, CASE WHEN m.is_deleted=1 THEN '' ELSE m.content END content,
      u.full_name, gm.role group_role
    FROM messages m JOIN users u ON u.id=m.user_id LEFT JOIN group_members gm ON gm.group_id=m.group_id AND gm.user_id=m.user_id
    WHERE m.group_id=? AND m.id>? ORDER BY m.id DESC LIMIT 200`).all(id, after).reverse());
}));

r.post('/groups/:id/messages', L.h((req, res) => {
  const id = gid(req);
  L.requireMember(id, req.user);
  L.rateLimit(`msg:${req.user.id}`, 20, 60000);
  const content = L.str(req.body?.content, 'Nội dung', { max: 2000 });
  // Lọc ngôn từ: chặn ngay, KHÔNG lưu; vi phạm nhiều lần => tạm khóa nhắn tin, báo mentor của nhóm
  G.guardMessage(req.user, content, {
    groupId: id, source: 'Thảo luận nhóm',
    onMuted: () => L.notifier.sendToGroupMentors(id, `${req.user.full_name} bị tạm khóa nhắn tin ${M.MUTE_MIN} phút vì nhiều lần gửi ngôn từ không phù hợp.`, `#/groups/${id}`),
  });
  const info = db.prepare('INSERT INTO messages (group_id,user_id,content) VALUES (?,?,?)').run(id, req.user.id, content);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));

r.delete('/messages/:mid', L.h((req, res) => {
  const m = db.prepare('SELECT * FROM messages WHERE id=?').get(L.int(req.params.mid, 'Tin nhắn', { min: 1 }));
  if (!m) throw L.notFound();
  const { role } = L.requireMember(m.group_id, req.user);
  if (m.user_id !== req.user.id && !L.isMentorRole(role)) throw L.forbidden('Chỉ người gửi hoặc mentor của nhóm được xóa tin nhắn.');
  db.prepare('UPDATE messages SET is_deleted=1 WHERE id=?').run(m.id);
  res.json({ ok: true });
}));

// ---------- Tài liệu ----------
r.get('/groups/:id/documents', L.h((req, res) => {
  const id = gid(req);
  L.requireMember(id, req.user);
  res.json(db.prepare(`SELECT d.id,d.title,d.original_name,d.size,d.mime,d.created_at,d.user_id,u.full_name
    FROM documents d JOIN users u ON u.id=d.user_id WHERE d.group_id=? ORDER BY d.id DESC`).all(id));
}));

r.post('/groups/:id/documents', (req, res, next) => {
  // Kiểm tra quyền TRƯỚC khi nhận file để người ngoài không thể đẩy file lên server
  try { L.requireMember(gid(req), req.user); } catch (e) { return next(e); }
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(L.bad('File vượt quá 10MB.'));
      return next(err.status ? err : L.bad(err.message));
    }
    try {
      if (!req.file) throw L.bad('Chưa chọn file.');
      const id = gid(req);
      const title = L.str(req.body?.title || req.file.originalname, 'Tiêu đề', { max: 150 });
      const original = path.basename(req.file.originalname).slice(0, 200);
      // Tên tài liệu / tên file cũng không được chứa ngôn từ không phù hợp
      G.checkText(req.user, `${title} ${original.replace(/[._-]+/g, ' ')}`, { label: 'Tên tài liệu', source: 'Tài liệu nhóm' });
      db.prepare('INSERT INTO documents (group_id,user_id,title,original_name,stored_name,size,mime) VALUES (?,?,?,?,?,?,?)')
        .run(id, req.user.id, title, original, req.file.filename, req.file.size, req.file.mimetype || 'application/octet-stream');
      const g = db.prepare('SELECT name FROM groups WHERE id=?').get(id);
      L.notifyGroup(id, req.user.id, `${req.user.full_name} chia sẻ tài liệu "${title}" trong nhóm "${g.name}".`, `#/groups/${id}`);
      res.status(201).json({ ok: true });
    } catch (e) {
      if (req.file) fs.rm(req.file.path, { force: true }, () => {});
      next(e);
    }
  });
});

r.get('/documents/:did/download', L.h((req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(L.int(req.params.did, 'Tài liệu', { min: 1 }));
  if (!d) throw L.notFound();
  L.requireMember(d.group_id, req.user); // chặn IDOR: đoán id tài liệu của nhóm khác
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(path.join(UPLOAD_DIR, d.stored_name), d.original_name); // luôn tải xuống (attachment), không render trong trình duyệt
}));

r.delete('/documents/:did', L.h((req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(L.int(req.params.did, 'Tài liệu', { min: 1 }));
  if (!d) throw L.notFound();
  const { role } = L.requireMember(d.group_id, req.user);
  if (d.user_id !== req.user.id && !L.isMentorRole(role)) throw L.forbidden('Chỉ người tải lên hoặc mentor của nhóm được xóa tài liệu.');
  db.prepare('DELETE FROM documents WHERE id=?').run(d.id);
  fs.rm(path.join(UPLOAD_DIR, d.stored_name), { force: true }, () => {});
  res.json({ ok: true });
}));

// ---------- Lịch học ----------
r.get('/groups/:id/sessions', L.h((req, res) => {
  const id = gid(req);
  L.requireMember(id, req.user);
  res.json(db.prepare(`SELECT ss.*, u.full_name creator FROM study_sessions ss LEFT JOIN users u ON u.id=ss.created_by
    WHERE group_id=? AND end_at >= ? ORDER BY start_at`).all(id, new Date(Date.now() - 86400000).toISOString()));
}));

r.post('/groups/:id/sessions', L.h((req, res) => {
  const id = gid(req);
  const { group, role } = L.requireMember(id, req.user);
  if (!L.isMentorRole(role)) throw L.forbidden('Chỉ mentor của nhóm được tạo lịch học.');
  const title = L.str(req.body?.title, 'Chủ đề buổi học', { min: 3, max: 120 });
  const location = L.str(req.body?.location, 'Địa điểm / link', { max: 200, optional: true });
  const s = new Date(req.body?.start_at), e = new Date(req.body?.end_at);
  if (isNaN(s) || isNaN(e)) throw L.bad('Thời gian không hợp lệ.');
  if (s.getTime() < Date.now() - 5 * 60000) throw L.bad('Không thể tạo buổi học trong quá khứ.');
  if (e <= s) throw L.bad('Giờ kết thúc phải sau giờ bắt đầu.');
  if (e - s > 8 * 3600000) throw L.bad('Một buổi học tối đa 8 tiếng.');
  const overlap = db.prepare('SELECT title FROM study_sessions WHERE group_id=? AND start_at < ? AND end_at > ?').get(id, e.toISOString(), s.toISOString());
  if (overlap) throw L.conflict(`Trùng giờ với buổi "${overlap.title}".`);
  db.prepare('INSERT INTO study_sessions (group_id,title,start_at,end_at,location,created_by) VALUES (?,?,?,?,?,?)')
    .run(id, title, s.toISOString(), e.toISOString(), location, req.user.id);
  L.notifyGroup(id, req.user.id, `Lịch học mới "${title}" trong nhóm "${group.name}".`, `#/groups/${id}`);
  res.status(201).json({ ok: true });
}));

r.delete('/sessions/:sid', L.h((req, res) => {
  const s = db.prepare('SELECT * FROM study_sessions WHERE id=?').get(L.int(req.params.sid, 'Buổi học', { min: 1 }));
  if (!s) throw L.notFound();
  const { role } = L.requireMember(s.group_id, req.user);
  if (!L.isMentorRole(role)) throw L.forbidden();
  db.prepare('DELETE FROM study_sessions WHERE id=?').run(s.id);
  res.json({ ok: true });
}));

// ---------- Lịch rảnh trong tuần ----------
const readSlots = (uid) => { const r0 = db.prepare('SELECT slots, updated_at FROM user_availability WHERE user_id=?').get(uid); return r0 ? { slots: JSON.parse(r0.slots), updated_at: r0.updated_at } : { slots: [], updated_at: null }; };

r.get('/me/availability', L.h((req, res) => res.json(readSlots(req.user.id))));
r.put('/me/availability', L.h((req, res) => {
  if (req.user.role === 'admin') throw L.forbidden('Quản trị viên không cần lịch rảnh.');
  const n = normalizeSlots(req.body?.slots);
  if (!n.ok) throw L.bad(n.error);
  db.prepare(`INSERT INTO user_availability (user_id,slots,updated_at) VALUES (?,?,datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET slots=excluded.slots, updated_at=excluded.updated_at`).run(req.user.id, JSON.stringify(n.value));
  res.json({ ok: true, count: n.value.length });
}));

/** Lịch rảnh của cả nhóm (chỉ thành viên xem) + gợi ý khung giờ học chung */
r.get('/groups/:id/availability', L.h((req, res) => {
  const id = gid(req);
  L.requireMember(id, req.user);
  const members = db.prepare(`SELECT u.id, u.full_name, gm.role, gm.class_name FROM group_members gm JOIN users u ON u.id=gm.user_id
    WHERE gm.group_id=? ORDER BY CASE gm.role WHEN 'leader' THEN 0 WHEN 'mentor' THEN 1 ELSE 2 END, u.full_name`).all(id)
    .map((m) => { const a = readSlots(m.id); return { ...m, slots: a.slots, has_set: a.updated_at !== null }; });
  res.json({ members, suggestions: suggestSlots(members.filter((m) => m.has_set)) });
}));

r.get('/my/schedule', L.h((req, res) => {
  res.json(db.prepare(`SELECT ss.*, g.name group_name FROM study_sessions ss
    JOIN group_members gm ON gm.group_id=ss.group_id AND gm.user_id=? JOIN groups g ON g.id=ss.group_id AND g.status='active'
    WHERE ss.end_at >= ? ORDER BY ss.start_at LIMIT 50`).all(req.user.id, new Date().toISOString()));
}));

module.exports = r;
