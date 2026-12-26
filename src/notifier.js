// Thành phần gửi thông báo — tách riêng để:
//  - Dễ bảo trì (Maintainability): sửa lỗi gửi thông báo chỉ ở một chỗ, không ảnh hưởng chức năng khác.
//  - Tái sử dụng (Reusability): chỉ phụ thuộc vào một đối tượng CSDL có prepare(), có thể dùng lại
//    cho ứng dụng khác (VD quản lý sự kiện) bằng cách tạo createNotifier(dbKhac).
//  - Không làm hỏng nghiệp vụ chính: lỗi khi gửi thông báo chỉ được ghi log, không làm thất bại thao tác.

function createNotifier(db, { log = console.error } = {}) {
  const insert = () => db.prepare('INSERT INTO notifications (user_id,content,link) VALUES (?,?,?)');
  function send(userId, content, link = '') {
    if (!userId) return false;
    try {
      insert().run(userId, String(content).slice(0, 500), link);
      return true;
    } catch (e) {
      log('[notifier] không gửi được thông báo:', e.message);
      return false;
    }
  }
  return {
    /** Gửi cho một người */
    send,
    /** Gửi cho nhiều người (bỏ trùng) */
    sendMany(userIds, content, link) {
      return [...new Set(userIds)].filter((id) => send(id, content, link)).length;
    },
    /** Gửi cho mọi thành viên của nhóm, trừ một người (thường là người thực hiện thao tác) */
    sendToGroup(groupId, exceptUserId, content, link) {
      const ids = db.prepare('SELECT user_id FROM group_members WHERE group_id=? AND user_id<>?').all(groupId, exceptUserId || 0).map((r) => r.user_id);
      return this.sendMany(ids, content, link);
    },
    /** Gửi cho các mentor (trưởng nhóm + mentor phụ) của nhóm */
    sendToGroupMentors(groupId, content, link) {
      const ids = db.prepare("SELECT user_id FROM group_members WHERE group_id=? AND role IN ('leader','mentor')").all(groupId).map((r) => r.user_id);
      return this.sendMany(ids, content, link);
    },
    /** Gửi cho mọi quản trị viên đang hoạt động */
    sendToAdmins(content, link) {
      const ids = db.prepare("SELECT id FROM users WHERE role='admin' AND is_locked=0").all().map((r) => r.id);
      return this.sendMany(ids, content, link);
    },
  };
}

module.exports = { createNotifier };
