// Chức năng quản trị — mọi route đều yêu cầu role admin ở BACKEND (không chỉ ẩn nút ở giao diện)
const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { db, tx, DATA_DIR } = require('../db');
const L = require('../lib');
const M = require('../moderation');

const r = express.Router();
r.use(L.requireRole('admin'));

/** Khi trưởng nhóm (mentor) rời đi: chuyển quyền cho mentor phụ lâu nhất; không còn ai thì nhóm chưa có trưởng nhóm */
function reassignLeader(gid) {
  const next = db.prepare("SELECT user_id FROM group_members WHERE group_id=? AND role='mentor' ORDER BY joined_at LIMIT 1").get(gid);
  if (next) {
    db.prepare("UPDATE group_members SET role='leader' WHERE group_id=? AND user_id=?").run(gid, next.user_id);
    L.notify(next.user_id, 'Bạn đã trở thành trưởng nhóm của một nhóm bạn đang hướng dẫn.', `#/groups/${gid}`);
  }
  db.prepare('UPDATE groups SET leader_id=? WHERE id=?').run(next ? next.user_id : null, gid);
  return next ? next.user_id : null;
}
/** Thêm mentor vào nhóm: nhóm chưa có trưởng nhóm thì mentor này làm trưởng nhóm */
function addMentorToGroup(gid, mentorId) {
  const hasLeader = db.prepare("SELECT 1 FROM group_members WHERE group_id=? AND role='leader'").get(gid);
  db.prepare('INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,?)').run(gid, mentorId, hasLeader ? 'mentor' : 'leader');
  if (!hasLeader) db.prepare('UPDATE groups SET leader_id=? WHERE id=?').run(mentorId, gid);
  return !hasLeader;
}

r.get('/stats', (_req, res) => {
  const c = (sql) => db.prepare(sql).get().c;
  res.json({
    users: c('SELECT COUNT(*) c FROM users'),
    mentees: c("SELECT COUNT(*) c FROM users WHERE role='mentee'"),
    mentors: c("SELECT COUNT(*) c FROM users WHERE role='mentor'"),
    locked: c('SELECT COUNT(*) c FROM users WHERE is_locked=1'),
    groups: c("SELECT COUNT(*) c FROM groups WHERE status='active'"),
    hidden_groups: c("SELECT COUNT(*) c FROM groups WHERE status='hidden'"),
    documents: c('SELECT COUNT(*) c FROM documents'),
    pending_reports: c("SELECT COUNT(*) c FROM reports WHERE status='pending'"),
    pending_groups: c("SELECT COUNT(*) c FROM groups WHERE status='pending'"),
    blocked_messages_24h: c("SELECT COUNT(*) c FROM moderation_logs WHERE created_at >= datetime('now','-1 day')"),
    groups_without_mentor: c("SELECT COUNT(*) c FROM groups g WHERE g.status='active' AND g.leader_id IS NULL"),
  });
});

// ---------- Người dùng ----------
r.get('/users', L.h((req, res) => {
  const q = typeof req.query.q === 'string' ? `%${req.query.q.trim().slice(0, 100)}%` : '%';
  const role = ['mentee', 'mentor', 'admin'].includes(req.query.role) ? req.query.role : null;
  const rows = db.prepare(`SELECT ${L.PUBLIC_USER} FROM users WHERE (full_name LIKE ? OR email LIKE ? OR student_code LIKE ?) ${role ? 'AND role=?' : ''} ORDER BY id DESC LIMIT 500`)
    .all(...[q, q, q, ...(role ? [role] : [])]);
  const subs = db.prepare('SELECT s.id,s.code,s.name FROM user_subjects us JOIN subjects s ON s.id=us.subject_id WHERE us.user_id=?');
  rows.forEach((u) => { u.subjects = subs.all(u.id); });
  res.json(rows);
}));

r.patch('/users/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Người dùng', { min: 1 });
  if (id === req.user.id) throw L.bad('Không thể tự khóa hoặc tự đổi vai trò của chính mình.');
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) throw L.notFound();
  const b = req.body || {};
  tx(() => {
    if (b.role !== undefined && b.role !== u.role) {
      const role = L.oneOf(b.role, 'Vai trò', ['mentee', 'mentor', 'admin']);
      if (u.role === 'admin' && db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND is_locked=0").get().c <= 1)
        throw L.bad('Không thể hạ quyền quản trị viên cuối cùng.');
      if (role === 'admin' && db.prepare('SELECT 1 FROM group_members WHERE user_id=?').get(id))
        throw L.bad('Người dùng phải rời mọi nhóm học tập trước khi trở thành quản trị viên.');
      if (role === 'mentor') {
        // CHỈ admin cấp quyền mentor, và phải chỉ định môn được hướng dẫn
        const ids = L.idList(b.subject_ids, 'Môn được hướng dẫn', 10);
        if (!ids.length) throw L.bad('Chọn ít nhất 1 môn mentor được hướng dẫn.');
        db.prepare('DELETE FROM user_subjects WHERE user_id=?').run(id);
        ids.forEach((s) => db.prepare('INSERT INTO user_subjects VALUES (?,?)').run(id, s));
        // Thành viên thường trở thành mentor của nhóm (nếu nhóm còn chỗ mentor), ngược lại rời nhóm
        db.prepare("SELECT group_id FROM group_members WHERE user_id=? AND role='member'").all(id).forEach(({ group_id }) => {
          const n = db.prepare("SELECT COUNT(*) c FROM group_members WHERE group_id=? AND role IN ('leader','mentor')").get(group_id).c;
          db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(group_id, id);
          const st = db.prepare('SELECT status FROM groups WHERE id=?').get(group_id).status;
          if (n < 3 && st === 'active') addMentorToGroup(group_id, id); // nhóm chưa có trưởng nhóm thì người này làm trưởng nhóm
        });
        db.prepare("UPDATE join_requests SET status='cancelled' WHERE user_id=? AND status='pending'").run(id);
        db.prepare("UPDATE mentor_requests SET status='cancelled' WHERE mentee_id=? AND status='pending'").run(id);
      }
      if (u.role === 'mentor' && role !== 'mentor') {
        // Thu hồi quyền mentor: rời vai trò mentor ở các nhóm, báo trưởng nhóm & admin nếu nhóm mất người duyệt
        db.prepare("SELECT g.id, g.name, gm.role FROM group_members gm JOIN groups g ON g.id=gm.group_id WHERE gm.user_id=? AND gm.role IN ('leader','mentor')").all(id).forEach((g) => {
          db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(g.id, id);
          if (g.role === 'leader') reassignLeader(g.id);
          L.notifyGroup(g.id, 0, `Mentor ${u.full_name} không còn hướng dẫn nhóm "${g.name}".`, `#/groups/${g.id}`);
        });
        db.prepare("UPDATE mentor_requests SET status='cancelled' WHERE mentor_id=? AND status='pending'").run(id);
        if (role === 'mentee') db.prepare('DELETE FROM user_subjects WHERE user_id=?').run(id);
      }
      db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); // buộc đăng nhập lại để nhận quyền mới
      L.audit(req.user.id, 'user.role', `#${id} ${u.email}: ${u.role} -> ${role}`);
      L.notify(id, role === 'mentor' ? 'Bạn đã được quản trị viên cấp quyền Mentor.' : `Vai trò tài khoản của bạn đã được đổi thành ${role}.`);
    }
    if (b.is_locked !== undefined) {
      const lock = b.is_locked ? 1 : 0;
      if (lock && u.role === 'admin' && db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND is_locked=0").get().c <= 1)
        throw L.bad('Không thể khóa quản trị viên cuối cùng.');
      db.prepare('UPDATE users SET is_locked=? WHERE id=?').run(lock, id);
      if (lock) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); // đăng xuất ngay lập tức
      L.audit(req.user.id, lock ? 'user.lock' : 'user.unlock', `#${id} ${u.email}${b.reason ? ' — ' + String(b.reason).slice(0, 200) : ''}`);
    }
  });
  res.json({ ok: true });
}));

r.post('/users/:id/reset-password', L.h(async (req, res) => {
  const id = L.int(req.params.id, 'Người dùng', { min: 1 });
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!u) throw L.notFound();
  if (id === req.user.id) throw L.bad('Hãy dùng chức năng đổi mật khẩu cho tài khoản của bạn.');
  const temp = 'Sc' + crypto.randomBytes(5).toString('hex') + '9';
  db.prepare('UPDATE users SET password_hash=?, must_change_password=1 WHERE id=?').run(await bcrypt.hash(temp, 10), id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
  L.audit(req.user.id, 'user.reset_password', `#${id} ${u.email}`);
  res.json({ temp_password: temp }); // chỉ hiển thị 1 lần; người dùng bắt buộc đổi khi đăng nhập
}));

// ---------- Môn mentor được hướng dẫn (chỉ admin chỉnh) ----------
r.put('/users/:id/subjects', L.h((req, res) => {
  const id = L.int(req.params.id, 'Người dùng', { min: 1 });
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role='mentor'").get(id);
  if (!u) throw L.notFound('Không tìm thấy mentor.');
  const ids = L.idList(req.body?.subject_ids, 'Môn được hướng dẫn', 10);
  if (!ids.length) throw L.bad('Mentor phải có ít nhất 1 môn hướng dẫn.');
  tx(() => {
    db.prepare('DELETE FROM user_subjects WHERE user_id=?').run(id);
    ids.forEach((s) => db.prepare('INSERT INTO user_subjects VALUES (?,?)').run(id, s));
  });
  L.audit(req.user.id, 'mentor.subjects', `#${id} ${JSON.stringify(ids)}`);
  res.json({ ok: true });
}));

// ---------- Môn học ----------
r.get('/subjects', (_req, res) => {
  res.json(db.prepare('SELECT s.*, (SELECT COUNT(*) FROM groups g WHERE g.subject_id=s.id) groups_count FROM subjects s ORDER BY s.name').all());
});
function readSubject(b) {
  const code = L.str(b.code, 'Mã môn', { min: 3, max: 20 }).toUpperCase();
  if (!/^[A-Z0-9]+$/.test(code)) throw L.bad('Mã môn chỉ gồm chữ và số.');
  return { code, name: L.str(b.name, 'Tên môn', { min: 2, max: 120 }), credits: L.int(b.credits, 'Số tín chỉ', { min: 1, max: 10 }) };
}
r.post('/subjects', L.h((req, res) => {
  const d = readSubject(req.body || {});
  if (db.prepare('SELECT 1 FROM subjects WHERE code=?').get(d.code)) throw L.conflict('Mã môn đã tồn tại.');
  db.prepare('INSERT INTO subjects (code,name,credits) VALUES (?,?,?)').run(d.code, d.name, d.credits);
  L.audit(req.user.id, 'subject.create', d.code);
  res.status(201).json({ ok: true });
}));
r.put('/subjects/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Môn', { min: 1 });
  const d = readSubject(req.body || {});
  if (db.prepare('SELECT 1 FROM subjects WHERE code=? AND id<>?').get(d.code, id)) throw L.conflict('Mã môn đã tồn tại.');
  const active = req.body?.is_active === undefined ? 1 : (req.body.is_active ? 1 : 0);
  const info = db.prepare('UPDATE subjects SET code=?,name=?,credits=?,is_active=? WHERE id=?').run(d.code, d.name, d.credits, active, id);
  if (!info.changes) throw L.notFound();
  L.audit(req.user.id, 'subject.update', `${d.code} active=${active}`);
  res.json({ ok: true });
}));
r.delete('/subjects/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Môn', { min: 1 });
  const used = db.prepare('SELECT (SELECT COUNT(*) FROM groups WHERE subject_id=?) + (SELECT COUNT(*) FROM guides WHERE subject_id=?) + (SELECT COUNT(*) FROM mentor_requests WHERE subject_id=?) c').get(id, id, id).c;
  if (used) throw L.conflict('Môn đang được sử dụng — hãy chuyển sang "ngừng hoạt động" thay vì xóa.');
  db.prepare('DELETE FROM subjects WHERE id=?').run(id);
  L.audit(req.user.id, 'subject.delete', `#${id}`);
  res.json({ ok: true });
}));

// ---------- Nhóm: duyệt đề nghị lập nhóm, phân công mentor (chỉ siêu dữ liệu, không đọc thảo luận riêng) ----------
const mentorsOf = db.prepare("SELECT u.id,u.full_name,gm.role FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? AND gm.role IN ('leader','mentor') ORDER BY gm.role='leader' DESC");
r.get('/groups', L.h((req, res) => {
  const status = ['pending', 'active', 'hidden', 'rejected'].includes(req.query.status) ? req.query.status : null;
  const rows = db.prepare(`SELECT g.*, ld.full_name leader_name, u.full_name creator_name, u.student_code creator_code, rv.full_name reviewer_name,
      (SELECT gm.class_name FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=g.created_by) creator_class,
      (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id AND gm.role='member') students,
      (SELECT COUNT(*) FROM reports rp WHERE rp.target_type='group' AND rp.target_id=g.id AND rp.status='pending') pending_reports,
      (SELECT id FROM subjects s WHERE s.code=g.subject_code) existing_subject_id
    FROM groups g JOIN users u ON u.id=g.created_by LEFT JOIN users ld ON ld.id=g.leader_id LEFT JOIN users rv ON rv.id=g.reviewed_by
    ${status ? 'WHERE g.status=?' : ''} ORDER BY g.id DESC`).all(...(status ? [status] : []));
  rows.forEach((g) => { g.mentor_list = mentorsOf.all(g.id); });
  res.json(rows);
}));

/** Duyệt / từ chối đề nghị lập nhóm. Duyệt bắt buộc phân công 1 mentor (người sẽ duyệt thành viên). */
r.post('/groups/:id/review', L.h((req, res) => {
  const id = L.int(req.params.id, 'Nhóm', { min: 1 });
  const action = L.oneOf(req.body?.action, 'Hành động', ['approve', 'reject']);
  const note = L.str(req.body?.note, 'Ghi chú', { min: action === 'reject' ? 5 : 0, max: 500, optional: action === 'approve' });
  let gname;
  tx(() => {
    const g = db.prepare("SELECT * FROM groups WHERE id=? AND status='pending'").get(id);
    if (!g) throw L.notFound('Nhóm không ở trạng thái chờ duyệt.');
    gname = g.name;
    if (action === 'reject') {
      db.prepare("UPDATE groups SET status='rejected', admin_note=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?").run(note, req.user.id, id);
      L.notify(g.created_by, `Đề nghị lập nhóm "${g.name}" bị từ chối: ${note}`, `#/groups/${id}`);
      return;
    }
    const mentorId = L.int(req.body?.mentor_id, 'Mentor phụ trách', { min: 1 });
    const mentor = db.prepare("SELECT * FROM users WHERE id=? AND role='mentor' AND is_locked=0").get(mentorId);
    if (!mentor) throw L.bad('Mentor phụ trách không hợp lệ.');
    let sub = db.prepare('SELECT * FROM subjects WHERE code=?').get(g.subject_code);
    if (sub && !sub.is_active) throw L.bad(`Môn ${g.subject_code} đang ngừng hoạt động — kích hoạt lại môn trước khi duyệt.`);
    if (!sub) {
      // Môn chưa có trong hệ thống => admin xác nhận thông tin và tạo môn mới
      const info = db.prepare('INSERT INTO subjects (code,name,credits) VALUES (?,?,?)').run(g.subject_code, g.subject_name, g.credits);
      sub = { id: Number(info.lastInsertRowid) };
      L.audit(req.user.id, 'subject.create', `${g.subject_code} (từ đề nghị nhóm #${id})`);
    }
    // Admin phân công => mentor được ghi nhận hướng dẫn môn này
    db.prepare('INSERT OR IGNORE INTO user_subjects VALUES (?,?)').run(mentorId, sub.id);
    // Mentor phụ trách nắm QUYỀN TRƯỞNG NHÓM; người đề nghị vẫn là thành viên
    db.prepare("UPDATE groups SET status='active', subject_id=?, leader_id=?, admin_note=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?").run(sub.id, mentorId, note, req.user.id, id);
    db.prepare("INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,'leader')").run(id, mentorId);
    L.notify(g.created_by, `Nhóm "${g.name}" đã được duyệt. Trưởng nhóm (mentor): ${mentor.full_name}.`, `#/groups/${id}`);
    L.notify(mentorId, `Bạn được phân công làm trưởng nhóm (mentor) "${g.name}" — bạn quản lý nhóm và duyệt thành viên.`, `#/groups/${id}`);
  });
  L.audit(req.user.id, `group.${action}`, `#${id} ${gname}${note ? ' — ' + note : ''}`);
  res.json({ ok: true });
}));

r.post('/groups/:id/mentors', L.h((req, res) => {
  const id = L.int(req.params.id, 'Nhóm', { min: 1 });
  const mentorId = L.int(req.body?.mentor_id, 'Mentor', { min: 1 });
  tx(() => {
    const g = db.prepare("SELECT * FROM groups WHERE id=? AND status IN ('active','hidden')").get(id);
    if (!g) throw L.notFound('Nhóm không tồn tại hoặc chưa được duyệt.');
    const m = db.prepare("SELECT * FROM users WHERE id=? AND role='mentor' AND is_locked=0").get(mentorId);
    if (!m) throw L.bad('Mentor không hợp lệ.');
    if (L.membership(id, mentorId)) throw L.conflict('Người này đã ở trong nhóm.');
    if (mentorsOf.all(id).length >= 3) throw L.conflict('Nhóm đã đủ 3 mentor.');
    addMentorToGroup(id, mentorId);
    if (g.subject_id) db.prepare('INSERT OR IGNORE INTO user_subjects VALUES (?,?)').run(mentorId, g.subject_id);
    L.notify(mentorId, `Bạn được phân công làm mentor nhóm "${g.name}".`, `#/groups/${id}`);
  });
  L.audit(req.user.id, 'group.assign_mentor', `#${id} mentor #${mentorId}`);
  res.json({ ok: true });
}));

r.delete('/groups/:id/mentors/:uid', L.h((req, res) => {
  const id = L.int(req.params.id, 'Nhóm', { min: 1 });
  const uid = L.int(req.params.uid, 'Mentor', { min: 1 });
  const m = db.prepare("SELECT role FROM group_members WHERE group_id=? AND user_id=? AND role IN ('leader','mentor')").get(id, uid);
  if (!m) throw L.notFound('Mentor không thuộc nhóm này.');
  tx(() => {
    db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(id, uid);
    if (m.role === 'leader') reassignLeader(id);
  });
  L.audit(req.user.id, 'group.remove_mentor', `#${id} mentor #${uid}`);
  res.json({ ok: true, remaining: mentorsOf.all(id).length });
}));

r.patch('/groups/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Nhóm', { min: 1 });
  const status = L.oneOf(req.body?.status, 'Trạng thái', ['active', 'hidden']);
  const info = db.prepare("UPDATE groups SET status=? WHERE id=? AND status IN ('active','hidden')").run(status, id);
  if (!info.changes) throw L.notFound('Chỉ ẩn/hiện được nhóm đã duyệt.');
  L.audit(req.user.id, `group.${status === 'hidden' ? 'hide' : 'show'}`, `#${id}`);
  res.json({ ok: true });
}));

// ---------- Báo cáo vi phạm ----------
r.get('/reports', L.h((req, res) => {
  const status = ['pending', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : 'pending';
  res.json(db.prepare(`SELECT rp.*, u.full_name reporter_name, o.full_name owner_name, o.role owner_role, o.is_locked owner_locked
    FROM reports rp JOIN users u ON u.id=rp.reporter_id LEFT JOIN users o ON o.id=rp.target_owner_id
    WHERE rp.status=? ORDER BY rp.id DESC`).all(status));
}));

r.post('/reports/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Báo cáo', { min: 1 });
  const action = L.oneOf(req.body?.action, 'Hành động', ['dismiss', 'remove_content', 'lock_user']);
  const note = L.str(req.body?.note, 'Ghi chú', { max: 500, optional: true });
  tx(() => {
    const rp = db.prepare("SELECT * FROM reports WHERE id=? AND status='pending'").get(id);
    if (!rp) throw L.notFound('Báo cáo không tồn tại hoặc đã xử lý.');
    if (action === 'remove_content' || (action === 'lock_user' && rp.target_type !== 'user')) {
      if (action === 'remove_content') {
        switch (rp.target_type) {
          case 'message': db.prepare('UPDATE messages SET is_deleted=1 WHERE id=?').run(rp.target_id); break;
          case 'document': {
            const d = db.prepare('SELECT stored_name FROM documents WHERE id=?').get(rp.target_id);
            if (d) { fs.rm(path.join(DATA_DIR, 'uploads', d.stored_name), { force: true }, () => {}); db.prepare('DELETE FROM documents WHERE id=?').run(rp.target_id); }
            break;
          }
          case 'guide': db.prepare('UPDATE guides SET is_hidden=1 WHERE id=?').run(rp.target_id); break;
          case 'dm': {
            const m = db.prepare('SELECT file_stored FROM direct_messages WHERE id=?').get(rp.target_id);
            db.prepare('UPDATE direct_messages SET is_deleted=1 WHERE id=?').run(rp.target_id);
            if (m?.file_stored) require('../uploads').removeFile(m.file_stored);
            break;
          }
          case 'group': db.prepare("UPDATE groups SET status='hidden' WHERE id=?").run(rp.target_id); break;
          case 'user': throw L.bad('Với báo cáo người dùng, hãy chọn "Khóa tài khoản".');
        }
      }
    }
    if (action === 'lock_user') {
      const o = db.prepare('SELECT * FROM users WHERE id=?').get(rp.target_owner_id);
      if (!o) throw L.notFound('Người dùng không còn tồn tại.');
      if (o.role === 'admin') throw L.bad('Không thể khóa quản trị viên qua báo cáo.');
      db.prepare('UPDATE users SET is_locked=1 WHERE id=?').run(o.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(o.id);
    }
    const status = action === 'dismiss' ? 'dismissed' : 'resolved';
    // Xử lý luôn các báo cáo khác cùng đối tượng
    const same = db.prepare("SELECT id, reporter_id FROM reports WHERE target_type=? AND target_id=? AND status='pending'").all(rp.target_type, rp.target_id);
    same.forEach((x) => {
      db.prepare('UPDATE reports SET status=?, admin_note=?, handled_by=? WHERE id=?').run(status, note, req.user.id, x.id);
      L.notify(x.reporter_id, `Báo cáo của bạn đã được xử lý: ${status === 'dismissed' ? 'không vi phạm' : 'đã xử lý vi phạm'}.`, '#/profile');
    });
    L.audit(req.user.id, `report.${action}`, `#${id} ${rp.target_type}#${rp.target_id} ${note}`);
  });
  res.json({ ok: true });
}));

// ---------- Kiểm duyệt ngôn từ ----------
r.get('/moderation', (_req, res) => {
  res.json({
    custom_words: db.prepare('SELECT b.id,b.word,b.created_at,u.full_name created_by_name FROM banned_words b LEFT JOIN users u ON u.id=b.created_by ORDER BY b.word').all(),
    logs: db.prepare(`SELECT m.id,m.content,m.matched,m.source,m.created_at,m.user_id,u.full_name,u.email,u.is_locked,g.name group_name,
        (SELECT COUNT(*) FROM moderation_logs x WHERE x.user_id=m.user_id) total
      FROM moderation_logs m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN groups g ON g.id=m.group_id ORDER BY m.id DESC LIMIT 200`).all(),
  });
});
r.post('/banned-words', L.h((req, res) => {
  const word = L.str(req.body?.word, 'Từ cấm', { min: 2, max: 40 }).toLowerCase().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N} ]+$/u.test(word)) throw L.bad('Từ cấm chỉ gồm chữ, số và khoảng trắng.');
  if (db.prepare('SELECT 1 FROM banned_words WHERE word=?').get(word)) throw L.conflict('Từ này đã có trong danh sách.');
  db.prepare('INSERT INTO banned_words (word,created_by) VALUES (?,?)').run(word, req.user.id);
  M.invalidateCustom();
  L.audit(req.user.id, 'banned_word.add', word);
  res.status(201).json({ ok: true });
}));
r.delete('/banned-words/:id', L.h((req, res) => {
  const id = L.int(req.params.id, 'Từ cấm', { min: 1 });
  const w = db.prepare('SELECT word FROM banned_words WHERE id=?').get(id);
  if (!w) throw L.notFound();
  db.prepare('DELETE FROM banned_words WHERE id=?').run(id);
  M.invalidateCustom();
  L.audit(req.user.id, 'banned_word.remove', w.word);
  res.json({ ok: true });
}));
/** Kiểm tra thử một câu (giúp admin xem bộ lọc có bắt nhầm không) */
r.post('/moderation/check', L.h((req, res) => {
  const text = L.str(req.body?.text, 'Câu kiểm tra', { max: 500 });
  res.json({ matched: M.findProfanity(text) });
}));

r.get('/audit-logs', (_req, res) => {
  res.json(db.prepare('SELECT a.*, u.full_name actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 300').all());
});

module.exports = r;
