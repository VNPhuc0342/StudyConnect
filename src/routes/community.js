// Kết nối mentor (khóa trên), hướng dẫn ôn tập, báo cáo vi phạm
const express = require('express');
const { db, tx } = require('../db');
const L = require('../lib');
const M = require('../moderation');

const r = express.Router();
r.use(L.requireAuth);

const MAX_PENDING_MENTOR_REQ = 5;

function mentorSubjects(uid) {
  return db.prepare('SELECT s.id,s.code,s.name FROM user_subjects us JOIN subjects s ON s.id=us.subject_id WHERE us.user_id=?').all(uid);
}

// ---------- Danh sách mentor (không lộ email — liên hệ qua yêu cầu kết nối) ----------
r.get('/mentors', L.h((req, res) => {
  const args = [];
  let sql = "SELECT id,full_name,cohort,bio FROM users u WHERE role='mentor' AND is_locked=0";
  if (req.query.subject_id) {
    sql += ' AND EXISTS (SELECT 1 FROM user_subjects us WHERE us.user_id=u.id AND us.subject_id=?)';
    args.push(L.int(req.query.subject_id, 'Môn học', { min: 1 }));
  }
  const rows = db.prepare(sql + ' ORDER BY cohort, full_name').all(...args).map((m) => ({
    ...m,
    subjects: mentorSubjects(m.id),
    groups_count: db.prepare("SELECT COUNT(*) c FROM group_members WHERE user_id=? AND role IN ('mentor','leader')").get(m.id).c,
    guides_count: db.prepare('SELECT COUNT(*) c FROM guides WHERE mentor_id=? AND is_hidden=0').get(m.id).c,
  }));
  res.json(rows);
}));

// ---------- Yêu cầu kết nối mentor ----------
r.get('/mentor-requests', L.h((req, res) => {
  const col = req.user.role === 'mentor' ? 'mentor_id' : 'mentee_id';
  if (req.user.role === 'admin') throw L.forbidden();
  res.json(db.prepare(`SELECT mr.*, s.name subject_name, g.name group_name,
      me.full_name mentee_name, me.cohort mentee_cohort, mt.full_name mentor_name
    FROM mentor_requests mr JOIN subjects s ON s.id=mr.subject_id LEFT JOIN groups g ON g.id=mr.group_id
    JOIN users me ON me.id=mr.mentee_id JOIN users mt ON mt.id=mr.mentor_id
    WHERE mr.${col}=? ORDER BY mr.id DESC`).all(req.user.id));
}));

r.post('/mentor-requests', L.requireRole('mentee'), L.h((req, res) => {
  const b = req.body || {};
  const mentor_id = L.int(b.mentor_id, 'Mentor', { min: 1 });
  const subject_id = L.int(b.subject_id, 'Môn học', { min: 1 });
  const group_id = L.int(b.group_id, 'Nhóm', { min: 1, optional: true });
  const message = L.str(b.message, 'Lời nhắn', { min: 10, max: 1000 });
  const mentor = db.prepare("SELECT * FROM users WHERE id=? AND role='mentor' AND is_locked=0").get(mentor_id);
  if (!mentor) throw L.notFound('Mentor không tồn tại.');
  if (!db.prepare('SELECT 1 FROM user_subjects WHERE user_id=? AND subject_id=?').get(mentor_id, subject_id))
    throw L.bad('Mentor này không hướng dẫn môn đã chọn.');
  if (group_id) {
    // Chỉ được mời mentor vào nhóm mình đang tham gia (chặn mời vào nhóm của người khác)
    if (!L.membership(group_id, req.user.id)) throw L.forbidden('Bạn chỉ có thể mời mentor vào nhóm mình đang tham gia.');
    if (db.prepare('SELECT status FROM groups WHERE id=?').get(group_id)?.status !== 'active') throw L.bad('Nhóm chưa được duyệt nên chưa thể mời mentor.');
    if (L.membership(group_id, mentor_id)) throw L.conflict('Mentor đã ở trong nhóm này.');
  }
  const pend = db.prepare("SELECT COUNT(*) c FROM mentor_requests WHERE mentee_id=? AND status='pending'").get(req.user.id).c;
  if (pend >= MAX_PENDING_MENTOR_REQ) throw L.bad(`Bạn chỉ được có tối đa ${MAX_PENDING_MENTOR_REQ} yêu cầu đang chờ.`);
  if (db.prepare("SELECT 1 FROM mentor_requests WHERE mentee_id=? AND mentor_id=? AND status='pending'").get(req.user.id, mentor_id))
    throw L.conflict('Bạn đã gửi yêu cầu cho mentor này, vui lòng chờ phản hồi.');
  db.prepare('INSERT INTO mentor_requests (mentee_id,mentor_id,subject_id,group_id,message) VALUES (?,?,?,?,?)')
    .run(req.user.id, mentor_id, subject_id, group_id, message);
  L.notify(mentor_id, `${req.user.full_name} gửi yêu cầu kết nối với bạn.`, '#/connections');
  res.status(201).json({ ok: true });
}));

r.post('/mentor-requests/:id/respond', L.requireRole('mentor'), L.h((req, res) => {
  const id = L.int(req.params.id, 'Yêu cầu', { min: 1 });
  const action = L.oneOf(req.body?.action, 'Hành động', ['accept', 'decline']);
  const reply = L.str(req.body?.reply, 'Phản hồi', { max: 1000, optional: true });
  let joinedGroup = false;
  tx(() => {
    const mr = db.prepare("SELECT * FROM mentor_requests WHERE id=? AND status='pending'").get(id);
    if (!mr) throw L.notFound('Yêu cầu không tồn tại hoặc đã được xử lý.');
    if (mr.mentor_id !== req.user.id) throw L.forbidden(); // chặn mentor khác trả lời hộ
    if (action === 'accept' && mr.group_id && !L.membership(mr.group_id, req.user.id)) {
      const g = db.prepare("SELECT * FROM groups WHERE id=? AND status='active'").get(mr.group_id);
      const stillMember = L.membership(mr.group_id, mr.mentee_id);
      if (g && stillMember) {
        const c = L.groupCounts(g.id);
        if ((c.mentors || 0) >= 3) throw L.conflict('Nhóm đã đủ 3 mentor.');
        const hasLeader = db.prepare("SELECT 1 FROM group_members WHERE group_id=? AND role='leader'").get(g.id);
        db.prepare('INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,?)').run(g.id, req.user.id, hasLeader ? 'mentor' : 'leader');
        if (!hasLeader) db.prepare('UPDATE groups SET leader_id=? WHERE id=?').run(req.user.id, g.id);
        joinedGroup = true;
      }
    }
    db.prepare('UPDATE mentor_requests SET status=?, reply=? WHERE id=?').run(action === 'accept' ? 'accepted' : 'declined', reply, id);
    L.notify(mr.mentee_id, `${req.user.full_name} đã ${action === 'accept' ? 'chấp nhận' : 'từ chối'} yêu cầu kết nối.`, '#/connections');
  });
  res.json({ ok: true, joined_group: joinedGroup });
}));

r.post('/mentor-requests/:id/cancel', L.requireRole('mentee'), L.h((req, res) => {
  const id = L.int(req.params.id, 'Yêu cầu', { min: 1 });
  const info = db.prepare("UPDATE mentor_requests SET status='cancelled' WHERE id=? AND mentee_id=? AND status='pending'").run(id, req.user.id);
  if (!info.changes) throw L.notFound('Không có yêu cầu đang chờ để hủy.');
  res.json({ ok: true });
}));

// ---------- Hướng dẫn ôn tập (mentor viết) ----------
r.get('/guides', L.h((req, res) => {
  const args = [];
  let sql = `SELECT gd.id,gd.title,gd.subject_id,gd.mentor_id,gd.created_at,gd.is_hidden, substr(gd.content,1,200) excerpt,
      s.name subject_name, u.full_name mentor_name, u.cohort mentor_cohort
    FROM guides gd JOIN subjects s ON s.id=gd.subject_id JOIN users u ON u.id=gd.mentor_id WHERE 1=1`;
  if (req.user.role !== 'admin') { sql += ' AND (gd.is_hidden=0 OR gd.mentor_id=?)'; args.push(req.user.id); }
  if (req.query.subject_id) { sql += ' AND gd.subject_id=?'; args.push(L.int(req.query.subject_id, 'Môn học', { min: 1 })); }
  if (req.query.mine === '1') { sql += ' AND gd.mentor_id=?'; args.push(req.user.id); }
  res.json(db.prepare(sql + ' ORDER BY gd.id DESC LIMIT 200').all(...args));
}));

function getGuide(id, user) {
  const g = db.prepare(`SELECT gd.*, s.name subject_name, u.full_name mentor_name, u.cohort mentor_cohort FROM guides gd
    JOIN subjects s ON s.id=gd.subject_id JOIN users u ON u.id=gd.mentor_id WHERE gd.id=?`).get(id);
  if (!g || (g.is_hidden && user.role !== 'admin' && g.mentor_id !== user.id)) throw L.notFound('Bài hướng dẫn không tồn tại.');
  return g;
}
r.get('/guides/:id', L.h((req, res) => res.json(getGuide(L.int(req.params.id, 'Bài', { min: 1 }), req.user))));

function readGuide(b, uid) {
  const d = {
    title: L.str(b.title, 'Tiêu đề', { min: 5, max: 150 }),
    content: L.str(b.content, 'Nội dung', { min: 20, max: 20000 }),
    subject_id: L.int(b.subject_id, 'Môn học', { min: 1 }),
  };
  if (!db.prepare('SELECT 1 FROM user_subjects WHERE user_id=? AND subject_id=?').get(uid, d.subject_id))
    throw L.forbidden('Bạn chỉ viết hướng dẫn cho môn đã được duyệt làm mentor.');
  return d;
}
r.post('/guides', L.requireRole('mentor'), L.h((req, res) => {
  const d = readGuide(req.body || {}, req.user.id);
  const info = db.prepare('INSERT INTO guides (mentor_id,subject_id,title,content) VALUES (?,?,?,?)').run(req.user.id, d.subject_id, d.title, d.content);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));
r.put('/guides/:id', L.requireRole('mentor'), L.h((req, res) => {
  const g = getGuide(L.int(req.params.id, 'Bài', { min: 1 }), req.user);
  if (g.mentor_id !== req.user.id) throw L.forbidden('Chỉ tác giả được sửa bài.');
  const d = readGuide(req.body || {}, req.user.id);
  db.prepare('UPDATE guides SET title=?,content=?,subject_id=? WHERE id=?').run(d.title, d.content, d.subject_id, g.id);
  res.json({ ok: true });
}));
r.delete('/guides/:id', L.h((req, res) => {
  const g = getGuide(L.int(req.params.id, 'Bài', { min: 1 }), req.user);
  if (g.mentor_id !== req.user.id && req.user.role !== 'admin') throw L.forbidden();
  db.prepare('DELETE FROM guides WHERE id=?').run(g.id);
  if (req.user.role === 'admin') L.audit(req.user.id, 'guide.delete', `#${g.id} ${g.title}`);
  res.json({ ok: true });
}));

// ---------- Chủ đề ôn tập theo môn ----------
/** Mentor được duyệt dạy môn đó, hoặc admin */
function canManageTopics(user, subjectId) {
  if (user.role === 'admin') return true;
  return user.role === 'mentor' && !!db.prepare('SELECT 1 FROM user_subjects WHERE user_id=? AND subject_id=?').get(user.id, subjectId);
}
r.get('/subjects/:id/topics', L.h((req, res) => {
  const sid = L.int(req.params.id, 'Môn học', { min: 1 });
  res.json({
    topics: db.prepare('SELECT id,title,description,position FROM subject_topics WHERE subject_id=? ORDER BY position, id').all(sid),
    can_manage: canManageTopics(req.user, sid),
  });
}));
r.post('/subjects/:id/topics', L.h((req, res) => {
  const sid = L.int(req.params.id, 'Môn học', { min: 1 });
  if (!db.prepare('SELECT 1 FROM subjects WHERE id=?').get(sid)) throw L.notFound('Môn học không tồn tại.');
  if (!canManageTopics(req.user, sid)) throw L.forbidden('Chỉ mentor hướng dẫn môn này hoặc quản trị viên được thêm chủ đề.');
  const title = L.str(req.body?.title, 'Tên chủ đề', { min: 2, max: 100 });
  const description = L.str(req.body?.description, 'Mô tả', { max: 300, optional: true });
  if (M.findProfanity(`${title} ${description}`).length) throw L.bad('Chủ đề chứa ngôn từ không phù hợp.');
  if (db.prepare('SELECT 1 FROM subject_topics WHERE subject_id=? AND title=?').get(sid, title)) throw L.conflict('Chủ đề đã tồn tại.');
  const pos = (db.prepare('SELECT MAX(position) m FROM subject_topics WHERE subject_id=?').get(sid).m || 0) + 1;
  db.prepare('INSERT INTO subject_topics (subject_id,title,description,position,created_by) VALUES (?,?,?,?,?)').run(sid, title, description, pos, req.user.id);
  res.status(201).json({ ok: true });
}));
r.delete('/topics/:id', L.h((req, res) => {
  const t = db.prepare('SELECT * FROM subject_topics WHERE id=?').get(L.int(req.params.id, 'Chủ đề', { min: 1 }));
  if (!t) throw L.notFound();
  if (!canManageTopics(req.user, t.subject_id)) throw L.forbidden();
  db.prepare('DELETE FROM subject_topics WHERE id=?').run(t.id);
  res.json({ ok: true });
}));

// ---------- Báo cáo vi phạm ----------
/** Người báo cáo phải THẤY được nội dung mới báo cáo được (không dò nội dung nhóm khác qua id) */
function resolveTarget(type, id, user) {
  switch (type) {
    case 'message': {
      const m = db.prepare('SELECT m.*, u.full_name FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.is_deleted=0').get(id);
      if (!m) throw L.notFound();
      L.requireMember(m.group_id, user);
      return { owner: m.user_id, snapshot: `[Tin nhắn của ${m.full_name} trong nhóm #${m.group_id}] ${m.content}` };
    }
    case 'document': {
      const d = db.prepare('SELECT d.*, u.full_name FROM documents d JOIN users u ON u.id=d.user_id WHERE d.id=?').get(id);
      if (!d) throw L.notFound();
      L.requireMember(d.group_id, user);
      return { owner: d.user_id, snapshot: `[Tài liệu của ${d.full_name}, nhóm #${d.group_id}] ${d.title} (${d.original_name})` };
    }
    case 'group': {
      const g = L.getVisibleGroup(id, user);
      return { owner: g.leader_id || g.created_by, snapshot: `[Nhóm] ${g.name} — ${g.description}` };
    }
    case 'guide': {
      const g = getGuide(id, user);
      return { owner: g.mentor_id, snapshot: `[Hướng dẫn] ${g.title}\n${g.content.slice(0, 500)}` };
    }
    case 'user': {
      const u = db.prepare('SELECT id,full_name,role FROM users WHERE id=?').get(id);
      if (!u) throw L.notFound();
      return { owner: u.id, snapshot: `[Người dùng] ${u.full_name} (${u.role})` };
    }
  }
  throw L.bad('Loại báo cáo không hợp lệ.');
}
r.post('/reports', L.h((req, res) => {
  if (req.user.role === 'admin') throw L.forbidden('Quản trị viên xử lý báo cáo, không gửi báo cáo.');
  const type = L.oneOf(req.body?.target_type, 'Loại', ['group', 'message', 'document', 'user', 'guide']);
  const id = L.int(req.body?.target_id, 'Đối tượng', { min: 1 });
  const reason = L.str(req.body?.reason, 'Lý do', { min: 10, max: 1000 });
  L.rateLimit(`report:${req.user.id}`, 10, 3600000);
  const t = resolveTarget(type, id, req.user);
  if (t.owner === req.user.id) throw L.bad('Không thể báo cáo nội dung của chính mình.');
  if (db.prepare("SELECT 1 FROM reports WHERE reporter_id=? AND target_type=? AND target_id=? AND status='pending'").get(req.user.id, type, id))
    throw L.conflict('Bạn đã báo cáo nội dung này, đang chờ xử lý.');
  db.prepare('INSERT INTO reports (reporter_id,target_type,target_id,target_snapshot,target_owner_id,reason) VALUES (?,?,?,?,?,?)')
    .run(req.user.id, type, id, t.snapshot, t.owner, reason);
  db.prepare("SELECT id FROM users WHERE role='admin' AND is_locked=0").all().forEach((a) => L.notify(a.id, 'Có báo cáo vi phạm mới cần xử lý.', '#/admin/reports'));
  res.status(201).json({ ok: true });
}));
r.get('/reports/mine', L.h((req, res) => {
  res.json(db.prepare('SELECT id,target_type,target_id,reason,status,admin_note,created_at FROM reports WHERE reporter_id=? ORDER BY id DESC').all(req.user.id));
}));

module.exports = r;
