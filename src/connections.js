// Quan hệ giữa người dùng: kết nối mentor-mentee, cùng nhóm, chặn — quyết định ai được nhắn tin riêng cho ai.
const { db } = require('./db');

/** Đã kết nối mentor ⇄ mentee (yêu cầu được chấp nhận và chưa kết thúc) */
function isConnected(a, b) {
  return !!db.prepare(`SELECT 1 FROM mentor_requests WHERE status='accepted'
    AND ((mentee_id=? AND mentor_id=?) OR (mentee_id=? AND mentor_id=?))`).get(a, b, b, a);
}
/** Cùng là thành viên của một nhóm đang hoạt động */
function shareGroup(a, b) {
  return !!db.prepare(`SELECT 1 FROM group_members x JOIN group_members y ON y.group_id=x.group_id AND y.user_id=?
    JOIN groups g ON g.id=x.group_id AND g.status='active' WHERE x.user_id=?`).get(b, a);
}
const hasBlocked = (blocker, blocked) => !!db.prepare('SELECT 1 FROM user_blocks WHERE blocker_id=? AND blocked_id=?').get(blocker, blocked);

/**
 * Kiểm tra quyền nhắn tin riêng từ user tới otherId.
 * @returns {{ ok: boolean, reason?: string }}
 */
function canMessage(user, otherId) {
  if (user.id === otherId) return { ok: false, reason: 'Không thể nhắn tin cho chính mình.' };
  const other = db.prepare('SELECT id, role, is_locked FROM users WHERE id=?').get(otherId);
  if (!other) return { ok: false, reason: 'Người dùng không tồn tại.' };
  if (user.role === 'admin' || other.role === 'admin') return { ok: false, reason: 'Tin nhắn riêng chỉ dành cho sinh viên và mentor.' };
  if (other.is_locked) return { ok: false, reason: 'Tài khoản này đang bị khóa.' };
  if (hasBlocked(user.id, otherId)) return { ok: false, reason: 'Bạn đã chặn người này. Bỏ chặn để nhắn tin.' };
  if (hasBlocked(otherId, user.id)) return { ok: false, reason: 'Bạn không thể nhắn tin cho người này.' };
  if (!isConnected(user.id, otherId) && !shareGroup(user.id, otherId))
    return { ok: false, reason: 'Chỉ nhắn tin được với người đã kết nối mentor hoặc đang cùng nhóm học.' };
  return { ok: true };
}

module.exports = { isConnected, shareGroup, hasBlocked, canMessage };
