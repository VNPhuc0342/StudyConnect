// Tin nhắn riêng 1-1 giữa mentee và mentor (đã kết nối) hoặc giữa các thành viên cùng nhóm.
// Bảo mật: chỉ 2 người trong cuộc trò chuyện đọc được (admin cũng không có API đọc tin nhắn riêng;
// chỉ thấy tin nhắn bị báo cáo qua bản sao trong báo cáo vi phạm).
const express = require('express');
const { db } = require('../db');
const L = require('../lib');
const G = require('../contentGuard');
const C = require('../connections');

const r = express.Router();
r.use(L.requireAuth);
const uid = (req) => L.int(req.params.userId, 'Người nhận', { min: 1 });

/** Danh sách người có thể nhắn + người đã từng nhắn, kèm tin cuối & số tin chưa đọc */
r.get('/dm', L.h((req, res) => {
  if (req.user.role === 'admin') return res.json([]);
  const me = req.user.id;
  const ids = new Set();
  // Đã kết nối mentor-mentee
  db.prepare("SELECT CASE WHEN mentee_id=? THEN mentor_id ELSE mentee_id END o FROM mentor_requests WHERE status='accepted' AND (mentee_id=? OR mentor_id=?)")
    .all(me, me, me).forEach((x) => ids.add(x.o));
  // Cùng nhóm đang hoạt động
  db.prepare(`SELECT DISTINCT y.user_id o FROM group_members x JOIN group_members y ON y.group_id=x.group_id AND y.user_id<>x.user_id
    JOIN groups g ON g.id=x.group_id AND g.status='active' WHERE x.user_id=?`).all(me).forEach((x) => ids.add(x.o));
  // Đã từng nhắn tin (vẫn xem lại được lịch sử)
  db.prepare('SELECT DISTINCT CASE WHEN sender_id=? THEN recipient_id ELSE sender_id END o FROM direct_messages WHERE sender_id=? OR recipient_id=?')
    .all(me, me, me).forEach((x) => ids.add(x.o));
  const user = db.prepare("SELECT id, full_name, role, cohort FROM users WHERE id=? AND role<>'admin'");
  const last = db.prepare(`SELECT id, sender_id, content, is_deleted, created_at FROM direct_messages
    WHERE (sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1`);
  const unread = db.prepare('SELECT COUNT(*) c FROM direct_messages WHERE sender_id=? AND recipient_id=? AND is_read=0 AND is_deleted=0');
  const list = [...ids].map((id) => {
    const u = user.get(id);
    if (!u) return null;
    const l = last.get(me, id, id, me);
    return {
      ...u, connected: C.isConnected(me, id), same_group: C.shareGroup(me, id),
      last: l ? { mine: l.sender_id === me, content: l.is_deleted ? 'Tin nhắn đã bị gỡ' : l.content.slice(0, 80), created_at: l.created_at } : null,
      unread: unread.get(id, me).c, can: C.canMessage(req.user, id).ok, blocked: C.hasBlocked(me, id),
    };
  }).filter(Boolean);
  list.sort((a, b) => (b.last?.created_at || '').localeCompare(a.last?.created_at || '') || a.full_name.localeCompare(b.full_name));
  res.json(list);
}));

/** Lịch sử trò chuyện với một người (đánh dấu đã đọc) */
r.get('/dm/:userId', L.h((req, res) => {
  const other = uid(req);
  const me = req.user.id;
  const u = db.prepare("SELECT id, full_name, role, cohort FROM users WHERE id=? AND role<>'admin'").get(other);
  if (!u || other === me) throw L.notFound('Người dùng không tồn tại.');
  const perm = C.canMessage(req.user, other);
  const hasHistory = db.prepare('SELECT 1 FROM direct_messages WHERE (sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)').get(me, other, other, me);
  if (!perm.ok && !hasHistory && !C.hasBlocked(me, other)) throw L.forbidden(perm.reason);
  const messages = db.prepare(`SELECT id, sender_id, CASE WHEN is_deleted=1 THEN '' ELSE content END content, is_deleted, is_read, created_at
    FROM direct_messages WHERE (sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 300`).all(me, other, other, me).reverse();
  db.prepare('UPDATE direct_messages SET is_read=1 WHERE sender_id=? AND recipient_id=? AND is_read=0').run(other, me);
  res.json({ user: u, messages, can_send: perm.ok, reason: perm.ok ? null : perm.reason, blocked: C.hasBlocked(me, other) });
}));

r.post('/dm/:userId', L.h((req, res) => {
  const other = uid(req);
  const perm = C.canMessage(req.user, other);
  if (!perm.ok) throw L.forbidden(perm.reason);
  L.rateLimit(`dm:${req.user.id}`, 30, 60000);
  const content = L.str(req.body?.content, 'Nội dung', { max: 2000 });
  G.guardMessage(req.user, content, { source: 'Tin nhắn riêng' });
  // Chỉ báo 1 thông báo khi người nhận chưa có tin chưa đọc nào từ người gửi (tránh spam thông báo)
  const hadUnread = db.prepare('SELECT 1 FROM direct_messages WHERE sender_id=? AND recipient_id=? AND is_read=0').get(req.user.id, other);
  const info = db.prepare('INSERT INTO direct_messages (sender_id,recipient_id,content) VALUES (?,?,?)').run(req.user.id, other, content);
  if (!hadUnread) L.notify(other, `${req.user.full_name} gửi tin nhắn riêng cho bạn.`, `#/messages/${req.user.id}`);
  res.status(201).json({ id: Number(info.lastInsertRowid) });
}));

/** Người gửi thu hồi tin nhắn của mình */
r.delete('/dm/messages/:id', L.h((req, res) => {
  const m = db.prepare('SELECT * FROM direct_messages WHERE id=?').get(L.int(req.params.id, 'Tin nhắn', { min: 1 }));
  if (!m || m.sender_id !== req.user.id) throw L.notFound();
  db.prepare('UPDATE direct_messages SET is_deleted=1 WHERE id=?').run(m.id);
  res.json({ ok: true });
}));

r.post('/dm/:userId/block', L.h((req, res) => {
  const other = uid(req);
  if (other === req.user.id) throw L.bad('Không thể tự chặn mình.');
  if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(other)) throw L.notFound();
  db.prepare('INSERT OR IGNORE INTO user_blocks (blocker_id,blocked_id) VALUES (?,?)').run(req.user.id, other);
  res.json({ ok: true });
}));
r.delete('/dm/:userId/block', L.h((req, res) => {
  db.prepare('DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?').run(req.user.id, uid(req));
  res.json({ ok: true });
}));

module.exports = r;
